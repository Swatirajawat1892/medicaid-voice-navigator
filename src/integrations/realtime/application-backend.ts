import type { UtteranceTurn } from "../../core/harness/confirmation-evidence";
import type { ResponseRecord } from "../../core/harness/voice-turn-tracker";
import { AccessEndedError, type ApplicationConversation, type Reply } from "../../core/voice/conversation";
import type { BackendCall, BackendResult, ConversationBackend, ResponseKind, ResponsePlan, Unclear } from "./conversation-backend";

/** Far more than one or two sentences: only stops a reply that does not end. */
const MAX_SPOKEN_TOKENS = 900;
/** Said before the question again: noise cut the assistant off. Unclear speech: see ApplicationConversation.unclear. */
const NOISE = "Let me say that again.";
/** Session defaults. Every reply carries its own instructions and tools; without them the assistant must not act. */
export const APPLICATION_SESSION_INSTRUCTIONS = "You are the Medicaid Application Navigator, an AI assistant in a synthetic demo. Follow the instructions that come with each reply. Without them, only say that you are getting ready. Never ask for Social Security or other ID numbers.";
const TROUBLE = `${APPLICATION_SESSION_INSTRUCTIONS}\n\nNOW: The saved application can't be reached right now, so nothing can be recorded. Say so in one sentence, say that answers already saved are safe, and ask the user to wait a moment and try again, or to continue on screen. Do not ask a form question.`;

/** Connects a voice session to one saved application. Calls run one at a time. */
export class ApplicationBackend implements ConversationBackend {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: { conversation: ApplicationConversation; onAccessEnded: () => void; record: (code: string) => void }) {}

  get selectsContext(): boolean {
    return this.deps.conversation.bounded;
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const r = this.queue.then(work);
    this.queue = r.catch(() => undefined);
    return r;
  }

  async version(): Promise<number> {
    return this.deps.conversation.revision;
  }

  planResponse(kind: ResponseKind, turns: UtteranceTurn[], unclear?: Unclear): Promise<ResponsePlan> {
    const c = this.deps.conversation;
    return this.exclusive(async () => {
      try {
        const r: Reply = await (kind === "greeting" ? c.greeting() : kind === "clarify" ? c.unclear(unclear ?? { attempt: 1, last: false }, turns) : kind === "resume" ? c.repeat(NOISE) : kind === "continuation" ? c.continue(turns) : c.respond(turns));
        return { forced: r.forced, forget: r.forget, ...(r.select ? { select: r.select } : {}), response: { instructions: r.instructions, tools: r.tools, tool_choice: r.toolChoice, ...(r.toolChoice === "none" ? { max_output_tokens: MAX_SPOKEN_TOKENS } : {}),
          // The reply is a tool call: words in front of it would only be filler, so they are not spoken.
          ...(r.forced ? { output_modalities: ["text"] } : {}),
          // An empty input gives this one reply a fresh start. With the history in view, the model sometimes
          // answered an earlier yes with "Okay" instead of saying the sentence (live evaluation).
          ...(r.standalone ? { input: [] } : {}) } };
      } catch (e) {
        if (e instanceof AccessEndedError) {
          this.deps.onAccessEnded();
          throw e;
        }
        this.deps.record("APPLICATION_UNREACHABLE");
        return { forced: false, ...(c.bounded ? { select: { turns: [], lastReply: false, toolResults: false } } : {}), response: { instructions: TROUBLE, tools: [], tool_choice: "none" } };
      }
    });
  }

  waitsForMore(turns: UtteranceTurn[]): string | null {
    return this.deps.conversation.waitsForMore(turns);
  }
  expectsSpelling(): boolean {
    return this.deps.conversation.expectsSpelling();
  }
  recoveryScope(): string | null {
    return this.deps.conversation.recoveryScope();
  }

  onResponseStarted(responseId: string, basisTurn: number): void {
    this.deps.conversation.onReplyStarted(responseId, basisTurn);
  }

  async readBackIds(responseId: string, transcript: string, hasAudio: boolean): Promise<string[]> {
    const id = this.deps.conversation.onReplyText(responseId, transcript, hasAudio);
    return id === null ? [] : [id];
  }

  wantsAnotherReply(r: { responseId: string; status: ResponseRecord["status"]; hasAudio: boolean; toolCalls: boolean }): boolean {
    const c = this.deps.conversation;
    if (r.toolCalls || r.status === "cancelled") {
      c.dropRepeat();
      return false;
    }
    if (!r.hasAudio) c.onReplyMissing(r.responseId);
    return c.takeRepeat();
  }

  async onPlayback(r: ResponseRecord, outcome: "delivered" | "interrupted", currentTurn: number): Promise<boolean> {
    return this.deps.conversation.onPlayback(r.responseId, outcome, currentTurn);
  }

  execute(call: BackendCall): Promise<BackendResult> {
    return this.exclusive(async () => {
      const started = performance.now();
      const entry = (status: string, code: string | null) => ({ turnId: call.turn.turnId, toolName: call.name.slice(0, 40), status, ...(code ? { code } : {}), durationMs: Math.round(performance.now() - started), version: this.deps.conversation.revision });
      try {
        const r = await this.deps.conversation.execute({ callId: call.callId, name: call.name, rawArguments: call.arguments, turns: call.turns, stale: call.turn.stale });
        return { output: r.output, applied: r.code !== "STALE_TURN", entry: entry(r.replayed ? "replayed" : r.ok ? "executed" : "rejected", r.code) };
      } catch (e) {
        if (e instanceof AccessEndedError) {
          this.deps.onAccessEnded();
          return { output: { ok: false, code: "SESSION_ENDED" }, applied: false, entry: entry("rejected", "ACCESS_ENDED") };
        }
        return { output: { ok: false, code: "NOT_SAVED", message: "Nothing could be recorded. Say so." }, applied: true, entry: entry("rejected", "APPLICATION_UNREACHABLE") };
      }
    });
  }

  onApplicationChanged(): Promise<"none" | "quiet" | "obsolete"> {
    return this.exclusive(async () => {
      try {
        return await this.deps.conversation.noticeChange();
      } catch (e) {
        if (e instanceof AccessEndedError) this.deps.onAccessEnded();
        else this.deps.record("APPLICATION_UNREACHABLE");
        return "none"; // Looked at again before the next reply.
      }
    });
  }

  async onCancelledCall(): Promise<void> {
    // Nothing was executed; the controller records it.
  }
}
