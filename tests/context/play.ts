import type { ApplicationCommand } from "@/core/application/commands";
import type { ApplicationView } from "@/core/application/view";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { auditEntry } from "@/server/applications/audit";
import { type CallerResult, createCaller, createJudge, type HistoryEvent, type Scenario, type Step } from "../../scripts/testing/live-scenarios.mjs";
import { type MemoryApplication, memoryApplication } from "../voice/talk";
import { type SimulatedCall, simulatedCall } from "./simulated-call";

/**
 * Plays a scenario of the live check with the same caller and the same judge, but with a MOCKED provider: a script plays the model.
 * Shows what the server does when the model does this, and nothing about the real model.
 */
/** The history as the database keeps it (application_events), written by the same function. */
export const historyOf = (app: MemoryApplication): HistoryEvent[] => app.s.log.map((x) => { const e = auditEntry(x.command, x); return { type: e.eventType, fieldId: e.fieldId, recordId: e.recordId, revision: x.revision }; });

type ToolCalls = NonNullable<Step["model"]>;
export interface Played { t: SimulatedCall; before: ApplicationView; log: { say: string; wrong: string[]; sees: string[] }[]; result: CallerResult; error: string | null }
export async function play(scenario: Scenario, o: Parameters<typeof simulatedCall>[0] & { /** Another model than the one that does everything right. `turn` counts what the caller said. */ model?: (say: string, right: ToolCalls, turn: number) => ToolCalls; /** What is transcribed instead of what was said. */ hears?: (say: string, turn: number) => string; /** What the assistant is asking about, if it is not what the server says. */ asks?: (key: string | null, turn: number) => string | null; /** Turns the transcriber was unsure of (probability 0.1). */ unsure?: (say: string, turn: number) => boolean } = {}): Promise<Played> {
  const { model = (_say: string, right: ToolCalls) => right, hears = (say: string) => say, asks = (key: string | null) => key, unsure = () => false, ...call } = o;
  const app = memoryApplication(scenario.start === "example" ? syntheticHousehold().scenario.state : undefined);
  await scenario.setup({ view: async () => app.view(), command: async (c: ApplicationCommand) => app.onScreen(c) });
  const before = app.view(), judge = createJudge(scenario, before), t = await simulatedCall({ context: "bounded", plan: confirmationPlan, app, ...call }), log: Played["log"] = [];
  let sees: string[] = [], turn = 0, heard = "";
  const caller = createCaller(scenario, judge, {
    view: async () => app.view(), history: async () => historyOf(app), heard: async () => heard, mark: () => (t.c as unknown as { timeline: { seq: number }[] }).timeline.at(-1)?.seq ?? 0, focus: async () => asks(t.conversation.snapshot().key, turn),
    say: async (step, cut) => {
      sees = [];
      const look = () => { sees.push(t.last().sees.map((i) => i.kind).join("+")); };
      const say = step.say ?? "", calls = [...model(say, step.model ?? [], ++turn)];
      await t.says(hears(say, turn), unsure(say, turn) ? 0.1 : 0.95);
      look();
      while (t.last().toolChoice !== "none" && calls.length) {
        const [name, args] = calls.shift()!;
        await t.replies(null, { tool: [name, typeof args === "function" ? (args as (i: string) => unknown)(t.last().instructions) : args] });
        look();
      }
      if (cut) {
        await t.replies(spoken(t), { heard: "cleared" });
        await t.says(cut);
        look();
      }
      heard = spoken(t);
      await t.replies(heard);
      return { interrupted: t.timeline("model_audio_interrupted").length > 0 };
    },
    // The transcriber finds no words.
    noise: async () => { const n = t.requests.length; await t.says(""); if (t.requests.length > n) await t.replies(spoken(t)); },
    silence: async () => 0,
    edit: async (key, raw) => {
      const i = key.indexOf("/"), address = i < 0 ? { fieldId: key, recordId: null } : { recordId: key.slice(0, i), fieldId: key.slice(i + 1) };
      app.onScreen({ type: "confirm", address, candidateId: app.onScreen({ type: "propose", address, raw }).candidateId! });
    },
  }, { onStep: (step, found) => log.push({ say: step.say ?? "", wrong: [...found.saves, ...found.missing, ...found.transient], sees }) });
  await t.replies(t.line());
  let error: string | null = null;
  try { await caller.run(); } catch (e) { error = (e as Error).message; }
  return { t, before, log, result: await caller.result(), error };
}
/** What an assistant that follows its instructions says. Some instructions have no given sentence. */
function spoken(t: SimulatedCall): string {
  const now = t.now();
  if (now.includes('"')) return t.line();
  return now.startsWith("Ask ") ? `${now.slice(4).split(".")[0]!}?` : `${/^Question: (.*?)(?: \(optional\))?$/m.exec(t.last().instructions)?.[1] ?? "Could you say that again?"}`;
}
