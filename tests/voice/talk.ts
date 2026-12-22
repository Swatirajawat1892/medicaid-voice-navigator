import { randomUUID } from "node:crypto";
import { applyCommand, type ApplicationCommand } from "@/core/application/commands";
import { ExecutionContext } from "@/core/application/execution-context";
import { type ApplicationView, projectApplication } from "@/core/application/view";
import { createFormState, type FormState, getAnswer } from "@/core/form-engine";
import type { UtteranceTurn } from "@/core/harness/confirmation-evidence";
import { ApplicationConversation, type ApplicationPort, type ConversationDeps, type ConversationEvent, type Reply } from "@/core/voice/conversation";
import type { ConfirmationPlan } from "@/core/voice/policy";
import type { ContextMode } from "@/core/voice/selection";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { spokenChoices } from "@forms/ohio-medicaid/2025-11/voice";
import { commandIdFor } from "@/server/applications/voice-port";
import { turn } from "./fixtures";

/** `npm run test:bounded` runs the whole voice suite in the other mode. */
export const testContext: ContextMode = process.env.VOICE_TEST_CONTEXT === "bounded" ? "bounded" : "full";

const ctx = { asOf: "2026-12-15" };

/** A saved application in memory with the repository's rules: revision check and idempotency. */
export function memoryApplication(initial: FormState = createFormState(reg)) {
  const s = { state: initial, applied: new Map<string, { candidateId?: string; recordId?: string }>(), commands: [] as ApplicationCommand[], /** Like application_events in the database: one entry for each revision. */ log: [] as { revision: number; command: ApplicationCommand; recordId?: string }[], /** "before": lost before saving; "after": saved, but the answer is lost. */ fail: null as "before" | "after" | null, reachable: true, queries: 0 };
  const view = () => projectApplication(reg, s.state);
  const apply = (command: ApplicationCommand, commandId: string, revision: number, context: ExecutionContext, binding: string | null) => {
    const done = s.applied.get(commandId);
    if (done) return { ok: true as const, view: view(), ...done, replayed: true };
    if (revision !== s.state.revision) return { ok: false as const, code: "STALE_REVISION" as const, needsClarification: false, view: view() };
    const r = applyCommand(reg, s.state, command, { ...ctx, provenance: context.provenance(commandId, binding) });
    if (!r.ok) return { ...r, view: view() };
    s.state = r.state;
    s.commands.push(command);
    s.log.push({ revision: s.state.revision, command, ...(r.recordId ? { recordId: r.recordId } : {}) });
    const ids = { ...(r.candidateId ? { candidateId: r.candidateId } : {}), ...(r.recordId ? { recordId: r.recordId } : {}) };
    s.applied.set(commandId, ids);
    return { ok: true as const, view: view(), ...ids, replayed: false };
  };
  const port: ApplicationPort = {
    load: async () => { s.queries++; if (!s.reachable) throw new Error("down"); return view(); },
    revision: async () => { s.queries++; if (!s.reachable) throw new Error("down"); return s.state.revision; },
    execute: async (command, o) => {
      if (s.fail === "before" || !s.reachable) throw new Error("down");
      const r = apply(command, o.commandId, o.expectedRevision, ExecutionContext.voice({ turnId: o.turnId }), "binding");
      if (s.fail === "after") throw new Error("lost");
      return r;
    },
    reconcile: async (id) => { if (!s.reachable) throw new Error("down"); const d = s.applied.get(id); return { view: view(), command: d ? { applied: true, ...d } : { applied: false } }; },
  };
  return {
    s, port, view,
    /** The person changes something on the page meanwhile. */
    onScreen: (command: ApplicationCommand) => {
      const r = apply(command, randomUUID(), s.state.revision, ExecutionContext.typed(), null);
      if (!r.ok) throw new Error(r.code);
      return r;
    },
    answer: (fieldId: string, recordId: string | null = null) => getAnswer(s.state, { fieldId, recordId }),
  };
}
export type MemoryApplication = ReturnType<typeof memoryApplication>;

/** SYNTHETIC. A conversation with a scripted assistant that says exactly what its instructions ask for. */
export async function talk(app: MemoryApplication = memoryApplication(), plan?: ConfirmationPlan, o: { context?: ContextMode; sameAnswers?: ConversationDeps["sameAnswers"] } = {}) {
  const events: ConversationEvent[] = [];
  const call = `call ${randomUUID()}`; // every call has its own binding
  const c = await ApplicationConversation.open({ registry: reg, port: app.port, phrases: spokenChoices, record: (e) => events.push(e), commandId: (a) => commandIdFor(call, a), ...(plan ? { plan } : {}), ...(o.sameAnswers ? { sameAnswers: o.sameAnswers } : {}), context: o.context ?? testContext });
  const turns: UtteranceTurn[] = [];
  let replies = 0;
  let calls = 0;
  let reply: Reply = await c.greeting();

  const now = () => reply.instructions.split("\nNOW: ")[1]!;
  /** What the assistant is told to say or ask. */
  const line = () => /(?:Say exactly|say exactly|Ask exactly|Ask|same meaning[^:]*): "((?:[^"]|"(?=[^.]*,))+?)"/.exec(now())?.[1] ?? now();
  const self = {
    c, app, events, turns,
    get reply() { return reply; },
    now, line,
    /** The assistant speaks. By default everything it was told, heard to the end. */
    speaks: (o: { text?: string; outcome?: "delivered" | "interrupted" | "none" } = {}) => {
      const id = `r${++replies}`;
      c.onReplyStarted(id, turns.at(-1)?.userTurnSeq ?? 0);
      c.onReplyText(id, o.text ?? `${now().includes("is that amount before taxes?") ? "Is that amount before taxes?" : line()}`, true);
      if (o.outcome !== "none") c.onPlayback(id, o.outcome ?? "delivered", turns.at(-1)?.userTurnSeq ?? 0);
      return self;
    },
    /** The assistant is asked to say the current question (again). */
    repeats: async (lead = "") => { reply = await c.repeat(lead); return self; },
    /** The reply after one that left something out, if the conversation asks for it. Returns whether it did. */
    recovers: async () => { const again = c.takeRepeat(); if (again) reply = await c.continue(turns); return again; },
    /** The user says something that the input gate accepted. */
    says: async (text: string, low?: Record<string, number>) => {
      turns.push(turn(text, (turns.at(-1)?.userTurnSeq ?? 0) + 1, low));
      reply = await c.respond(turns);
      return self;
    },
    /** The model calls a tool; then the next reply is prepared. */
    calls: async (name: string, args: unknown, o: { callId?: string; stale?: boolean } = {}) => {
      const r = await c.execute({ callId: o.callId ?? `call_${++calls}`, name, rawArguments: JSON.stringify(args), turns, stale: o.stale ?? false });
      reply = await c.continue(turns);
      return r;
    },
    /** Answer, tool call, read-back, yes. */
    tell: async (text: string, value: unknown) => {
      self.speaks();
      await self.says(text);
      const r = await self.calls("propose_answer", { value });
      if (!r.ok) throw new Error(`${text}: ${r.code}`);
      self.speaks();
      await self.says("Yes, that's correct.");
      return self;
    },
    plain: async (text: string) => { self.speaks(); await self.says(text); return self; },
    skip: async () => { self.speaks(); await self.says("Skip that for now."); await self.calls("defer_question", { as: "later" }); return self; },
    view: (): ApplicationView => app.view(),
  };
  return self;
}
