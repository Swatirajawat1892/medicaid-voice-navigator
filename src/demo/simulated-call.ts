import { ApplicationConversation } from "@/core/voice/conversation";
import { ApplicationBackend } from "@/integrations/realtime/application-backend";
import { VoiceSessionController } from "@/integrations/realtime/voice-session-controller";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { ohioMedicaidRegistry as registry } from "@forms/ohio-medicaid/2025-11";
import { spokenChoices } from "@forms/ohio-medicaid/2025-11/voice";
import type { DemoApplication } from "./application";
import type { Persona, Utterance } from "./persona";

/**
 * SIMULATED CALL for the demo. No AI, no network, no microphone, no sound, no
 * cost.
 *
 * Real: the turn controller, the conversation (grounding, read-backs,
 * confirmation, groups), the form engine and every command. They run here in
 * the page instead of on the voice server.
 * Mocked: the Realtime provider, the caller's voice and the model's choice of
 * tool. The provider sends the same events as the real one; the assistant says
 * exactly the sentence the conversation asks for.
 */
type ServerEvent = { type: string; [k: string]: unknown };
export interface SimulatedCallOptions {
  app: DemoApplication;
  persona: Persona;
  /** Every provider event, as the page's data channel would receive it. */
  onEvent: (e: ServerEvent) => void;
  /** Whether the assistant can be heard. The real page measures it. */
  onAudible: (audible: boolean) => void;
  /** After an event has been processed. */
  onChange: () => void;
  /** Waits in demo time. Tests pass one that does not wait. */
  sleep: (ms: number) => Promise<void>;
}

const GREETING = "Hello. I'm an AI assistant, and this is a demo with made-up information.";
const WELCOME_BACK = "Welcome back. I'm an AI assistant, and this is a demo with made-up information. Your answers are still here.";
/** Speaking rate of the caption model, so the words appear while they are "spoken". */
const MS_PER_CHARACTER = 1000 / 15;
const THINKING_MS = 550;
const ANSWERS_AFTER_MS = 1_300;

/** The sentence the assistant was told to say. */
export function spokenLine(instructions: string): string {
  const now = instructions.split("\nNOW: ").at(-1)!;
  const line = /(?:say exactly|with exactly this): "(.+)"/i.exec(now)?.[1] ?? "Sorry, could you say that again?";
  return now.startsWith("This is the start of the call") ? `${GREETING} ${line}` : now.startsWith("The user returned") ? `${WELCOME_BACK} ${line}` : line;
}

export class SimulatedCall {
  private n = 0;
  private ended = false;
  private playing: string | null = null;
  private generating: string | null = null;
  private understood: Utterance["tool"] = null;
  /** The caller's next words wait for this: a newer reply, or the end, replaces it. */
  private turn = 0;
  private callerSpeaking = false;
  private waiting = false;
  private open = true;

  private constructor(private readonly o: SimulatedCallOptions, readonly conversation: ApplicationConversation, readonly controller: VoiceSessionController) {}

  static async start(o: SimulatedCallOptions): Promise<SimulatedCall> {
    const id = crypto.randomUUID();
    let call: SimulatedCall | null = null;
    const conversation = await ApplicationConversation.open({ registry, port: o.app.port, phrases: spokenChoices, plan: confirmationPlan, record: () => undefined, commandId: (action) => `${id}/${action}` });
    const controller = new VoiceSessionController({ backend: new ApplicationBackend({ conversation, onAccessEnded: () => undefined, record: () => undefined }), send: (e) => call?.receive(e as ServerEvent), clock: () => performance.now(), gate: "guarded", interruption: "controlled" });
    call = new SimulatedCall(o, conversation, controller);
    controller.requestGreeting();
    return call;
  }

  end(): void {
    this.ended = true;
    this.turn++;
    this.controller.close();
  }
  /** Whether the caller can be heard: not muted, not paused, and the talk button held if there is one. */
  setMicrophone(open: boolean): void {
    this.open = open;
    if (open && this.waiting) void this.callerTurn(0);
  }
  /** The page's Interrupt, Pause and Hold to talk: what the voice server does for them. */
  interrupt(): void {
    this.controller.interruptNow();
  }
  repeatQuestion(): void {
    this.conversation.retry();
    this.controller.requestUiFollowUp({ interrupt: true });
  }
  async applicationChanged(): Promise<void> {
    await this.controller.applicationChanged();
    this.o.onChange();
  }

  private emit(e: ServerEvent): void {
    if (this.ended) return;
    this.o.onEvent(e);
    void this.controller.handle(e).then(() => this.controller.idle()).then(() => { if (!this.ended) this.o.onChange(); });
  }

  /** What the voice server sends to the provider. */
  private receive(e: ServerEvent): boolean {
    if (this.ended) return false;
    switch (e.type) {
      case "response.create":
        void this.reply((e.response ?? {}) as { instructions?: string; tool_choice?: unknown });
        break;
      case "response.cancel":
        if (this.generating) {
          const id = this.generating;
          this.generating = null;
          this.emit({ type: "response.done", response: { id, status: "cancelled", output: [] } });
        }
        break;
      case "output_audio_buffer.clear":
        if (this.playing) {
          const id = this.playing;
          this.playing = null;
          this.o.onAudible(false);
          this.emit({ type: "output_audio_buffer.cleared", response_id: id });
          void this.callerTurn();
        }
        break;
      case "conversation.item.delete":
        this.emit({ type: "conversation.item.deleted", item_id: e.item_id });
        break;
    }
    return true;
  }

  private async reply(r: { instructions?: string; tool_choice?: unknown }): Promise<void> {
    this.turn++;
    const id = `resp_${++this.n}`;
    await this.o.sleep(THINKING_MS);
    if (this.ended) return;
    this.generating = id;
    this.emit({ type: "response.created", response: { id } });
    if (r.tool_choice !== "none" && this.understood) {
      const [name, args] = this.understood;
      this.understood = null;
      this.generating = null;
      this.emit({ type: "response.done", response: { id, status: "completed", output: [{ id: `fc_${id}`, type: "function_call", name, call_id: `call_${id}`, arguments: JSON.stringify(args), status: "completed" }] } });
      return;
    }
    const text = spokenLine(r.instructions ?? "");
    const item = `msg_${id}`;
    this.playing = id;
    this.emit({ type: "output_audio_buffer.started", response_id: id });
    for (const delta of text.match(/\S+\s*/g) ?? []) this.emit({ type: "response.output_audio_transcript.delta", response_id: id, item_id: item, delta });
    this.emit({ type: "response.output_audio_transcript.done", response_id: id, item_id: item, transcript: text });
    this.o.onAudible(true);
    if (this.generating === id) {
      this.generating = null;
      this.emit({ type: "response.done", response: { id, status: "completed", output: [{ id: item, type: "message", content: [{ type: "output_audio", transcript: text }] }] } });
    }
    await this.o.sleep(Math.max(900, text.length * MS_PER_CHARACTER));
    if (this.ended || this.playing !== id) return; // Interrupted meanwhile.
    this.playing = null;
    this.emit({ type: "output_audio_buffer.stopped", response_id: id });
    this.o.onAudible(false);
    await this.callerTurn();
  }

  /** The caller answers whatever the conversation asks now. */
  private async callerTurn(after = ANSWERS_AFTER_MS): Promise<void> {
    const turn = ++this.turn;
    this.waiting = false;
    await this.controller.idle();
    await this.o.sleep(after);
    if (turn !== this.turn || this.ended || this.callerSpeaking || this.playing) return;
    if (!this.open) {
      this.waiting = true;
      return;
    }
    const { step } = this.conversation;
    const person = this.conversation.snapshot().personId;
    const label = person === null ? null : ((await this.o.app.port.load()).people.find((p) => p.recordId === person)?.label ?? null);
    if (turn !== this.turn) return;
    const u = this.o.persona(step, label);
    if (!u) return;
    this.callerSpeaking = true;
    const item = `item_${++this.n}`;
    this.emit({ type: "input_audio_buffer.speech_started", audio_start_ms: 0 });
    await this.o.sleep(Math.max(800, u.say.length * MS_PER_CHARACTER));
    this.understood = u.tool;
    this.callerSpeaking = false;
    this.emit({ type: "input_audio_buffer.speech_stopped", audio_end_ms: 900 });
    this.emit({ type: "input_audio_buffer.committed", item_id: item });
    this.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript: u.say, logprobs: u.say.split(/(?=\s)/).map((token) => ({ token, logprob: Math.log(0.97) })) });
  }
}
