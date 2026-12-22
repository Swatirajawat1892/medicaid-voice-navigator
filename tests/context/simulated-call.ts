import { ApplicationConversation, type ConversationEvent } from "@/core/voice/conversation";
import type { ConfirmationPlan } from "@/core/voice/policy";
import type { ContextMode } from "@/core/voice/selection";
import type { Step } from "@/core/voice/steps";
import { ApplicationBackend } from "@/integrations/realtime/application-backend";
import { type TimelineEntry, VoiceSessionController } from "@/integrations/realtime/voice-session-controller";
import { commandIdFor } from "@/server/applications/voice-port";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { spokenChoices } from "@forms/ohio-medicaid/2025-11/voice";
import { type MemoryApplication, memoryApplication } from "../voice/talk";

/**
 * SYNTHETIC. A whole call against the real controller, backend and
 * conversation. The provider is simulated: it keeps the conversation's items
 * like the Realtime API and adds up what each reply would have as input.
 *
 * Token counts are ESTIMATES. Text: 0.221 tokens per character plus 13, fitted
 * to 155 replies without conversation of the recorded call of 2026-12-17
 * (largest error 38 tokens). Tools: the same rate, not measured separately.
 * User audio: 10 tokens per second (OpenAI's cost guide), at 2.5 words per
 * second. Nothing is counted as cached.
 */
export const TOKENS_PER_CHARACTER = 0.2211;
const textTokens = (s: string) => Math.ceil(s.length * TOKENS_PER_CHARACTER);
const audioTokens = (s: string) => Math.ceil((s.split(/\s+/).length / 2.5 + 0.4) * 10);

interface Item { id: string; kind: "user" | "assistant" | "call" | "output"; text: number; audio: number; callId?: string; said?: string }
export interface Request {
  eventId: string;
  instructions: string;
  tools: { name: string }[];
  toolChoice: unknown;
  /** Undefined: the whole conversation. */
  refs: string[] | undefined;
  /** What the model would see, oldest first. */
  sees: Item[];
  inputText: number;
  inputAudio: number;
  turns: number;
}
type Refuse = (refs: string[]) => boolean;

export async function simulatedCall(o: { context?: ContextMode; app?: MemoryApplication; plan?: ConfirmationPlan; refuse?: Refuse; binding?: string; unclear?: ConstructorParameters<typeof VoiceSessionController>[0]["unclear"]; holdMs?: number } = {}) {
  const app = o.app ?? memoryApplication();
  const events: ConversationEvent[] = [];
  const binding = o.binding ?? "binding";
  const conversation = await ApplicationConversation.open({ registry: reg, port: app.port, phrases: spokenChoices, record: (e) => { events.push(e); c.record(e as never); }, commandId: (a) => commandIdFor(binding, a), ...(o.plan ? { plan: o.plan } : {}), ...(o.context ? { context: o.context } : {}) });
  const sent: Record<string, unknown>[] = [], requests: Request[] = [], items: Item[] = [], errors: Record<string, unknown>[] = [];
  let n = 0, clock = 0, userTurns = 0;
  const add = (i: Item) => { items.push(i); return i; };
  const send = (e: Record<string, unknown>) => {
    sent.push(e);
    if (e.type === "conversation.item.delete") {
      const at = items.findIndex((i) => i.id === e.item_id);
      if (at >= 0) items.splice(at, 1);
    } else if (e.type === "conversation.item.create") {
      const i = e.item as { id?: string; type: string; call_id?: string; output?: string };
      add({ id: i.id ?? `auto_${++n}`, kind: i.type === "function_call_output" ? "output" : "user", text: textTokens(i.output ?? JSON.stringify(i)), audio: 0, ...(i.call_id ? { callId: i.call_id } : {}) });
    } else if (e.type === "response.create") {
      const r = (e.response ?? {}) as { instructions: string; tools: { name: string }[]; tool_choice: unknown; input?: { type: string; id: string }[] };
      const refs = r.input?.map((x) => x.id);
      if (refs && (refs.some((id) => !items.some((i) => i.id === id)) || (refs.length > 0 && o.refuse?.(refs)))) {
        errors.push({ type: "error", error: { type: "invalid_request_error", code: "item_not_found", event_id: e.event_id } });
        return true;
      }
      const sees = refs ? refs.map((id) => items.find((i) => i.id === id)!) : [...items];
      requests.push({ eventId: String(e.event_id), instructions: r.instructions, tools: r.tools, toolChoice: r.tool_choice, refs, sees, turns: userTurns,
        inputText: 13 + textTokens(r.instructions) + (r.tools.length ? textTokens(JSON.stringify(r.tools)) : 0) + sees.reduce((s, i) => s + i.text, 0), inputAudio: sees.reduce((s, i) => s + i.audio, 0) });
    }
    return true;
  };
  const c: VoiceSessionController = new VoiceSessionController({ backend: new ApplicationBackend({ conversation, onAccessEnded: () => undefined, record: () => undefined }), send, clock: () => (clock += 10), gate: "guarded", transcriptWaitMs: 60, ...(o.unclear ? { unclear: o.unclear } : {}), ...(o.holdMs !== undefined ? { holdMs: o.holdMs } : {}) });
  const ev = async (e: Record<string, unknown>) => {
    await c.handle(e as { type: string });
    await c.idle();
    while (errors.length) { await c.handle(errors.shift() as { type: string }); await c.idle(); }
  };
  const last = () => requests.at(-1)!;
  const now = () => last().instructions.split("\nNOW: ")[1]!;
  const self = {
    app, c, conversation, events, sent, requests, items, ev, last, now,
    /** What the reply must say: the last quoted sentence, so that "end with exactly this" is found too. */
    line: () => [...now().matchAll(/"([^"]+)"/g)].at(-1)?.[1] ?? "All right.",
    timeline: (kind: string): TimelineEntry[] => (c as unknown as { timeline: TimelineEntry[] }).timeline.filter((x) => x.kind === kind),
    replies: async (text: string | null, r: { tool?: [string, unknown]; callId?: string; status?: string; heard?: "stopped" | "cleared"; ids?: boolean } = {}) => {
      const id = `resp_${++n}`, out: Record<string, unknown>[] = [];
      await ev({ type: "response.created", response: { id } });
      if (text) {
        await ev({ type: "output_audio_buffer.started", response_id: id });
        const item = add({ id: `msg_${n}`, kind: "assistant", text: textTokens(text), audio: 0, said: text });
        out.push({ ...(r.ids === false ? {} : { id: item.id }), type: "message", content: [{ type: "output_audio", transcript: text }] });
      }
      if (r.tool) {
        const callId = r.callId ?? `call_${n}`, args = JSON.stringify(r.tool[1]);
        const item = add({ id: `fc_${n}`, kind: "call", text: textTokens(r.tool[0] + args), audio: 0, callId });
        out.push({ ...(r.ids === false ? {} : { id: item.id }), type: "function_call", name: r.tool[0], call_id: callId, arguments: args, status: "completed" });
      }
      await ev({ type: "response.done", response: { id, status: r.status ?? "completed", output: out } });
      if (text) await ev({ type: `output_audio_buffer.${r.heard ?? "stopped"}`, response_id: id });
      return id;
    },
    /** `low`: words heard with this probability instead. `ms`: how long the speech took. `next`: speech that starts before this turn is transcribed. */
    says: async (text: string, p: number | { p?: number; low?: Record<string, number>; ms?: number; next?: () => Promise<void> } = 0.95) => {
      const o = typeof p === "number" ? { p } : p;
      const item = add({ id: `item_${++n}`, kind: "user", text: 0, audio: audioTokens(text), said: text });
      userTurns++;
      await ev({ type: "input_audio_buffer.speech_started", audio_start_ms: n * 1000 });
      await ev({ type: "input_audio_buffer.speech_stopped", audio_end_ms: n * 1000 + (o.ms ?? 900) });
      await ev({ type: "input_audio_buffer.committed", item_id: item.id });
      await o.next?.();
      await ev({ type: "conversation.item.input_audio_transcription.completed", item_id: item.id, transcript: text, logprobs: text.split(/(?=\s)/).map((token) => ({ token, logprob: Math.log(o.low?.[token.trim().replace(/[.,!?]/g, "")] ?? o.p ?? 0.95) })) });
      return item.id;
    },
    /** The speech of the next turn begins, as when a pause splits one answer. Ended by `says`. */
    starts: async () => { await ev({ type: "input_audio_buffer.speech_started", audio_start_ms: (n + 1) * 1000 }); },
    get userTurns() { return userTurns; },
    /** Says the line, hears the answer, calls the tool if the reply has to. */
    tell: async (text: string, value: unknown, tool = "propose_answer") => {
      await self.replies(self.line());
      await self.says(text);
      if (last().toolChoice !== "none") await self.replies(null, { tool: [tool, tool === "correct_answer" ? value : { value }] });
    },
    confirm: async () => { await self.replies(self.line()); await self.says("Yes, that's correct."); },
  };
  c.requestGreeting();
  await c.idle();
  return self;
}
export type SimulatedCall = Awaited<ReturnType<typeof simulatedCall>>;

const NAMES = ["Maria", "Daniel", "Lucia", "Robert", "Emily", "Oliver"];
/** One plausible answer for every kind of question: what the caller says, and what the model makes of it. */
export function answerTo(step: Extract<Step, { kind: "answer" }>, people: number, yes: ReadonlySet<string>): { say: string; value: unknown } {
  const f = step.field, id = f.address.fieldId;
  switch (f.dataType) {
    case "boolean": return yes.has(id) ? { say: "Yes.", value: "yes" } : { say: "No.", value: "no" };
    case "person_name": return id.includes("first") ? { say: `${NAMES[Math.max(0, people - 1) % NAMES.length]}.`, value: NAMES[Math.max(0, people - 1) % NAMES.length] } : { say: "Example.", value: "Example" };
    case "date": return { say: "March 4th, 1988.", value: "1988-03-04" };
    case "phone": return { say: "614 555 0142.", value: "6145550142" };
    case "email": return { say: "maria at example dot org.", value: "maria@example.org" };
    case "money": return { say: "900 dollars before taxes.", value: "900" };
    case "integer": return { say: "2.", value: "2" };
    case "address": return { say: "100 Sample Street, Columbus, Ohio 43004.", value: { line1: "100 Sample Street", city: "Columbus", state: "OH", zip: "43004" } };
    case "enum": case "multi_select": {
      const choice = f.choices.find((x) => yes.has(`${id}=${x.value}`)) ?? f.choices.find((x) => !f.input.exclusive.includes(x.value) && x.label !== "Other") ?? f.choices[0]!;
      const label = choice.label.replace(/\s*\([^)]*\)/g, "");
      return { say: `${label}.`, value: f.dataType === "enum" ? choice.value : [choice.value] };
    }
    default: return { say: "Sample Bakery.", value: "Sample Bakery" };
  }
}

/**
 * A caller who answers every question until the form is done or the number of
 * turns is reached. `extra`: things said at given turns, such as corrections,
 * with the tool call the model makes if it is asked to.
 */
export async function talkThrough(t: SimulatedCall, o: { turns: number; yes?: readonly string[]; members?: readonly string[]; extra?: Readonly<Record<number, { say: string; tool?: [string, unknown] }>> }): Promise<void> {
  const yes = new Set(o.yes ?? []), members = [...(o.members ?? [])], tries = new Map<string, number>();
  let value: [string, unknown] | null = null, extra = new Map(Object.entries(o.extra ?? {}).map(([k, v]) => [Number(k), v]));
  extra = new Map([...extra].sort((a, b) => a[0] - b[0]));
  for (let guard = 0; guard < o.turns * 6; guard++) {
    const { toolChoice } = t.last();
    const count = t.requests.length;
    if (toolChoice !== "none" && value) {
      const v: [string, unknown] = typeof toolChoice === "object" && (toolChoice as { name: string }).name !== value[0] && value[0] === "propose_answer" ? [(toolChoice as { name: string }).name, value[1]] : value;
      value = null;
      await t.replies(null, { tool: v });
      if (t.requests.length > count) continue;
    } else await t.replies(t.line());
    if (t.requests.length > count) continue;
    if (t.userTurns >= o.turns) return;
    const step = t.conversation.step;
    if (step.kind === "done") return;
    const due = [...extra].find(([at]) => at <= t.userTurns);
    if (due) {
      extra.delete(due[0]);
      value = due[1].tool ?? null;
      await t.says(due[1].say);
      continue;
    }
    const n = (tries.get(step.id) ?? 0) + 1;
    tries.set(step.id, n);
    if (n > 3 && step.kind !== "confirm" && step.kind !== "review") {
      value = ["defer_question", { as: "later" }];
      await t.says("Skip that for now.");
    } else if (step.kind === "confirm" || step.kind === "review") await t.says("Yes, that's correct.");
    else if (step.kind === "answer") {
      const a = answerTo(step, t.app.s.commands.filter((x) => x.type === "add_record" && x.groupId === "household_member").length, yes);
      value = ["propose_answer", { value: a.value }];
      await t.says(a.say);
    } else {
      const { group } = step, list = group.groupId;
      const next = group.isPeople && group.records.length > 0 ? members.shift() : undefined;
      if (step.kind === "add" && group.records.length === 0 && n === 1) {
        // The first person, or the job, income or coverage the caller said there is.
        value = ["add_record", group.isPeople ? { list, name: "Maria" } : { list, ...(group.needsPerson ? { person: "Maria" } : {}) }];
        await t.says(step.yesAdds ? "Yes." : group.needsPerson || group.isPeople ? "Maria." : "Yes.");
      } else if (next) {
        value = ["add_record", { list, relationship: next }];
        await t.says(`Yes, my ${next}.`);
      } else {
        value = step.kind === "add" ? ["defer_question", { as: "later" }] : ["complete_collection", { list }];
        await t.says(step.kind === "add" ? "Skip that for now." : "No, nothing else.");
      }
    }
  }
}
