import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { ContextMode } from "../../core/voice/selection";
import { z } from "zod";
import { APP_BUILD } from "../../config/build";
import { listWritableFields, getFieldDefinition, normalizeFieldValue } from "../../core/form-engine/field-catalog";
import type { Executor } from "../../core/harness/executor";
import type { ApplicationStateRepository } from "../../core/state/repository";
import type { TrustedScope } from "../../core/state/types";
import { type RealtimeCallsApi, type SidebandSocket, UpstreamError } from "./openai-calls";
import type { ApplicationConversation, ConversationEvent } from "../../core/voice/conversation";
import { APPLICATION_SESSION_INSTRUCTIONS, ApplicationBackend } from "./application-backend";
import { buildRealtimeSession, describeAudioConfig, micConstraints, type VoiceConfig } from "./session-config";
import { VoiceSessionController } from "./voice-session-controller";
import { transcriptFile } from "./transcript-file";
import type { Telemetry, VoiceTelemetry } from "../../observability/types";

export const DEMO_ACTOR_ID = "demo-actor"; // no end-user auth in the demo (documented)

export type VoiceErrorCode =
  | "SESSION_NOT_FOUND"
  | "TOO_MANY_SESSIONS"
  | "OPENAI_NOT_CONFIGURED"
  | "CALL_ALREADY_STARTED"
  | "SESSION_ENDED"
  | "INVALID_SDP"
  | "INVALID_METRIC"
  | "INVALID_CONFIRMATION"
  | "INVALID_TYPED_VALUE"
  | "INVALID_CLIENT_AUDIO"
  | "UPSTREAM_CALL_FAILED"
  | "UPSTREAM_NO_CALL_ID"
  /** Saved applications: the grant was refused. Deliberately does not say why. */
  | "VOICE_ACCESS_DENIED"
  | "APPLICATIONS_UNAVAILABLE"
  | "NOT_AVAILABLE_HERE";

const ApplicationSessionSchema = z.object({ grant: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();

export class VoiceError extends Error {
  constructor(public readonly code: VoiceErrorCode, public readonly httpStatus: number) {
    super(code);
    this.name = "VoiceError";
  }
}

type SessionStatus = "created" | "connecting" | "connected" | "ended" | "failed";
type SidebandStatus = "idle" | "connecting" | "open" | "reconnecting" | "closed" | "failed";

export const ClientMetricSchema = z
  .object({
    // sound_held, sustained_speech, closing_words: how long the sound was, decided by the page's microphone filter.
    kind: z.enum(["first_audible_after_speech_stopped", "interruption_to_silence", "speech_to_silence", "sound_held", "sustained_speech", "closing_words",
      // possible_speech: the page turned the assistant down. talk_released: how long the button was held. The others only say that it happened.
      "possible_speech", "talk_pressed", "talk_released", "hold_to_talk_on", "hold_to_talk_off"]),
    valueMs: z.number().min(0).max(60_000),
    responseId: z.string().max(64).regex(/^[A-Za-z0-9_-]*$/).optional(),
  })
  .strict();
export type ClientMetric = z.infer<typeof ClientMetricSchema> & { atMs: number };

export const ScreenConfirmationSchema = z
  .object({ proposalId: z.string().min(1).max(64), expectedVersion: z.number().int().min(0) })
  .strict();

/** Deliberate typed input of the first name (synthetic demo values only). */
export const TypedProposalSchema = z
  .object({ value: z.string().min(1).max(50), expectedVersion: z.number().int().min(0) })
  .strict();

/** Browser-reported microphone facts (metadata only; no device labels or IDs). */
export const ClientAudioSchema = z
  .object({
    audioTracks: z.number().int().min(0).max(16),
    liveAudioTracks: z.number().int().min(0).max(16),
    peerConnections: z.number().int().min(0).max(16),
    settings: z
      .object({
        echoCancellation: z.boolean().nullable(),
        noiseSuppression: z.boolean().nullable(),
        autoGainControl: z.boolean().nullable(),
        sampleRate: z.number().int().min(0).max(384_000).nullable(),
        channelCount: z.number().int().min(0).max(32).nullable(),
      })
      .strict(),
    speechGate: z.boolean().optional(),
    /** The browser is driven by a test. Only separates test costs from real ones. */
    automated: z.boolean().optional(),
    requested: z.object({ echoCancellation: z.boolean(), noiseSuppression: z.boolean(), autoGainControl: z.boolean() }).strict(),
  })
  .strict();
export type ClientAudio = z.infer<typeof ClientAudioSchema> & { atMs: number };

/** Opens a saved application from a single-use grant. Implemented by the server runtime. */
export interface ApplicationAccess {
  /** Null for any grant that cannot be used. Throws if saved applications can't be reached. */
  open(grant: string, record: (e: ConversationEvent) => void): Promise<{ conversation: ApplicationConversation; applicationId: string; bindingId: string; end(): Promise<void> } | null>;
}
type OpenApplication = NonNullable<Awaited<ReturnType<ApplicationAccess["open"]>>>;

/** A browser that received a session but never connected gives its permission back after this time. */
const UNUSED_APPLICATION_SESSION_MS = 90_000;
const APPLICATION_SESSION_MS = 60 * 60_000;

interface VoiceSession {
  scope: TrustedScope;
  /** Set for a saved application; null for the isolated first-name test. */
  saved: OpenApplication | null;
  tokenHash: Buffer;
  createdAt: number;
  expiresAt: number;
  endedAt: number | null;
  status: SessionStatus;
  endReason: string | null;
  callId: string | null;
  socket: SidebandSocket | null;
  sidebandStatus: SidebandStatus;
  reconnectAttempts: number;
  controller: VoiceSessionController;
  clientMetrics: ClientMetric[];
  clientAudio: ClientAudio | null;
  telemetry: VoiceTelemetry | null;
}

export interface VoiceSessionManagerOptions {
  repo: ApplicationStateRepository;
  execute: Executor;
  api: RealtimeCallsApi | null;
  config: VoiceConfig;
  applications?: ApplicationAccess;
  /** Called once when a session ends: what happened and how well speech was understood. Never words, values or names. */
  onEnded?: (report: SessionReport) => void;
  /** SYNTHETIC DEMO ONLY (VOICE_TRANSCRIPTS_DIR): a local transcript file per call with a saved application. */
  transcriptsDir?: string;
  /** Traces, metrics and logs (docs/OBSERVABILITY.md). */
  telemetry?: Telemetry;
  /** Only to show it there. The conversation gets its plan from `applications`. */
  confirmationMode?: "grouped" | "immediate";
  contextMode?: ContextMode;
  now?: () => number;
  maxActiveSessions?: number;
  ttlMs?: number;
  retainEndedMs?: number;
  maxReconnects?: number;
}

export interface SessionReport {
  savedApplication: boolean;
  endReason: string | null;
  audio: ReturnType<typeof describeAudioConfig>;
  clientAudio: ClientAudio | null;
  inputTurns: ReturnType<VoiceSessionController["inputTurns"]>;
  timeline: VoiceSessionController["timeline"];
  clientMetrics: ClientMetric[];
}

/** Connects the calls of one application in the cost report. One-way, so telemetry never contains the application's ID. */
export const applicationRef = (applicationId: string) => `app_${createHash("sha256").update(`cost:${applicationId}`).digest("hex").slice(0, 16)}`;
const hashToken = (token: string) => createHash("sha256").update(token).digest();

export class VoiceSessionManager {
  private readonly sessions = new Map<string, VoiceSession>();
  private readonly now: () => number;
  private readonly maxActive: number;
  private readonly ttlMs: number;
  private readonly retainEndedMs: number;
  private readonly maxReconnects: number;
  private sweeper: NodeJS.Timeout | null = null;

  constructor(private readonly opts: VoiceSessionManagerOptions) {
    this.now = opts.now ?? Date.now;
    this.maxActive = opts.maxActiveSessions ?? 3;
    this.ttlMs = opts.ttlMs ?? 20 * 60_000;
    this.retainEndedMs = opts.retainEndedMs ?? 5 * 60_000;
    this.maxReconnects = opts.maxReconnects ?? 2;
  }

  startSweeper(intervalMs = 30_000): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => void this.sweep(), intervalMs);
    this.sweeper.unref();
  }

  private assertCapacity() {
    const active = [...this.sessions.values()].filter((s) => s.status !== "ended" && s.status !== "failed").length;
    if (active >= this.maxActive) throw new VoiceError("TOO_MANY_SESSIONS", 429);
  }

  /** The isolated first-name test (TASK-002). Not connected to any saved application. */
  async create() {
    this.assertCapacity();
    const sessionId = `vs_${randomUUID()}`;
    const scope: TrustedScope = { sessionId, applicationId: `app_${sessionId}`, actorId: DEMO_ACTOR_ID, channel: "voice" };
    await this.opts.repo.createSession(scope, listWritableFields().map((f) => f.fieldId));
    return this.register(scope, null);
  }

  /**
   * A voice session for a saved application. The grant from the request body
   * is redeemed here, once; application and actor come from that, never from
   * the request. An earlier voice session for the same application is stopped.
   */
  async createForApplication(raw: unknown) {
    const parsed = ApplicationSessionSchema.safeParse(raw);
    if (!parsed.success) throw new VoiceError("VOICE_ACCESS_DENIED", 403);
    if (!this.opts.applications) throw new VoiceError("APPLICATIONS_UNAVAILABLE", 503);
    const pending: ConversationEvent[] = [];
    let session: VoiceSession | null = null;
    const record = (e: ConversationEvent) => (session ? session.controller.record(e) : pending.push(e));
    let saved: OpenApplication | null;
    try {
      saved = await this.opts.applications.open(parsed.data.grant, record);
    } catch {
      throw new VoiceError("APPLICATIONS_UNAVAILABLE", 503);
    }
    if (!saved) throw new VoiceError("VOICE_ACCESS_DENIED", 403);
    // Redeeming already ended the older permission; this also stops its audio and tools.
    for (const s of this.sessions.values()) if (s.saved?.applicationId === saved.applicationId) await this.end(s, "replaced");
    try {
      this.assertCapacity();
    } catch (e) {
      await this.release(saved);
      throw e;
    }
    const sessionId = `vs_${randomUUID()}`;
    const created = this.register({ sessionId, applicationId: saved.applicationId, actorId: `voice:${saved.bindingId}`, channel: "voice" }, saved);
    session = this.sessions.get(sessionId)!;
    for (const e of pending) session.controller.record(e);
    session.controller.record({ kind: "session_bound", version: saved.conversation.revision });
    return created;
  }

  private register(scope: TrustedScope, saved: OpenApplication | null) {
    const sessionId = scope.sessionId;

    const token = randomBytes(32).toString("base64url");
    const createdAt = this.now();
    const session: VoiceSession = {
      scope,
      tokenHash: hashToken(token),
      createdAt,
      saved,
      expiresAt: createdAt + (saved ? APPLICATION_SESSION_MS : this.ttlMs),
      endedAt: null,
      status: "created",
      endReason: null,
      callId: null,
      socket: null,
      sidebandStatus: "idle",
      reconnectAttempts: 0,
      clientMetrics: [],
      clientAudio: null,
      telemetry: this.opts.telemetry?.voiceSession({ sessionId, savedApplication: saved !== null, model: this.opts.config.model, reasoningEffort: this.opts.config.reasoningEffort ?? "default", transcriptionModel: this.opts.config.transcriptionModel, ...(saved ? { applicationRef: applicationRef(saved.applicationId), interruptionMode: this.opts.config.interruption ?? "controlled", confirmationMode: this.opts.confirmationMode, contextMode: this.opts.contextMode } : {}) }) ?? null,
      controller: undefined as unknown as VoiceSessionController,
    };
    const { telemetry } = session;
    const observed = (b: ApplicationBackend) => telemetry?.backend(b) ?? b;
    session.controller = new VoiceSessionController({
      ...(saved
        ? { backend: observed(new ApplicationBackend({ conversation: saved.conversation, onAccessEnded: () => void this.end(session, "access_ended"), record: (code) => session.controller.record({ kind: "application_error", code }) })) }
        : { scope, repo: this.opts.repo, execute: this.opts.execute }),
      requested: { model: this.opts.config.model, reasoningEffort: this.opts.config.reasoningEffort },
      clock: () => this.now() - createdAt,
      send: (event) => this.send(session, event),
      ...(telemetry ? { telemetry } : {}),
      gate: this.opts.config.inputGate ?? "guarded",
      inputMode: this.opts.config.inputMode ?? "audio",
      transcriptWaitMs: this.opts.config.transcriptWaitMs ?? 2500,
      ...(saved && this.opts.transcriptsDir ? { transcript: transcriptFile(this.opts.transcriptsDir, sessionId, `${this.opts.config.model}, reasoning ${this.opts.config.reasoningEffort ?? "default"}, context ${this.opts.contextMode ?? "full"}`, () => this.now() - createdAt) } : {}),
      ...(saved ? { interruption: this.opts.config.interruption ?? "controlled" } : {}),
    });
    this.sessions.set(sessionId, session);
    session.controller.record({ kind: "session_created" });
    return {
      sessionId,
      sessionToken: token,
      expiresAt: new Date(session.expiresAt).toISOString(),
      model: this.opts.config.model,
      voice: this.opts.config.voice,
      turnDetection: this.opts.config.turnDetection,
      // speechGate: the page holds sounds back while the assistant speaks.
      mic: { ...micConstraints(this.opts.config), ...(saved && (this.opts.config.interruption ?? "controlled") === "controlled" ? { speechGate: true } : {}) },
    };
  }

  /** Constant-time token check. Returns the session only for the right token. */
  authorize(sessionId: string, token: string | undefined): VoiceSession {
    const session = this.sessions.get(sessionId);
    if (!session || !token) throw new VoiceError("SESSION_NOT_FOUND", 404);
    const presented = hashToken(token);
    if (!timingSafeEqual(presented, session.tokenHash)) throw new VoiceError("SESSION_NOT_FOUND", 404);
    return session;
  }

  /** Browser SDP offer -> OpenAI (server-side key) -> SDP answer; then attach the sideband. */
  async startCall(session: VoiceSession, offerSdp: string): Promise<string> {
    if (session.status === "ended" || session.status === "failed") throw new VoiceError("SESSION_ENDED", 409);
    if (session.status !== "created") throw new VoiceError("CALL_ALREADY_STARTED", 409);
    if (!this.opts.api) throw new VoiceError("OPENAI_NOT_CONFIGURED", 503);
    if (typeof offerSdp !== "string" || !offerSdp.startsWith("v=0") || offerSdp.length > 20_000) {
      throw new VoiceError("INVALID_SDP", 400);
    }
    session.status = "connecting";
    const state = session.saved ? { instructions: APPLICATION_SESSION_INSTRUCTIONS } : await this.opts.repo.getState(session.scope.sessionId);
    if (!state) throw new VoiceError("SESSION_NOT_FOUND", 404);
    try {
      const { answerSdp, callId } = await this.opts.api.createCall(offerSdp, buildRealtimeSession(this.opts.config, state));
      session.callId = callId;
      // Ended (or replaced) while the provider was connecting: do not bring it back to life.
      if ((session.status as SessionStatus) === "ended") {
        await this.opts.api.hangup(callId).catch(() => undefined);
        throw new VoiceError("SESSION_ENDED", 409);
      }
      session.status = "connected";
      session.controller.record({ kind: "call_created" });
      this.openSideband(session);
      return answerSdp;
    } catch (err) {
      if (err instanceof VoiceError) throw err;
      if (session.saved) await this.release(session.saved);
      session.status = "failed";
      session.endedAt = this.now();
      const code = err instanceof UpstreamError ? err.code : "UPSTREAM_CALL_FAILED";
      session.controller.record({ kind: "call_failed", code, ...(err instanceof UpstreamError && err.status ? { status: String(err.status) } : {}) });
      throw new VoiceError(code, 502);
    }
  }

  private openSideband(session: VoiceSession): void {
    if (!this.opts.api || !session.callId) return;
    session.sidebandStatus = session.reconnectAttempts > 0 ? "reconnecting" : "connecting";
    const socket = this.opts.api.openSideband(session.callId);
    session.socket = socket;
    const isReconnect = session.reconnectAttempts > 0;
    socket.on("open", () => {
      session.sidebandStatus = "open";
      session.controller.record({ kind: "sideband_open" });
      // Realtime only responds after user input unless asked. Request the
      // opening turn (AI disclosure + first question) once, never on reconnect
      // (the controller also refuses a second greeting).
      if (!isReconnect) session.controller.requestGreeting();
    });
    socket.on("message", (data) => {
      let event: unknown;
      try {
        event = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (event && typeof event === "object" && typeof (event as { type?: unknown }).type === "string") {
        void session.controller.handle(event as { type: string });
      }
    });
    socket.on("error", () => session.controller.record({ kind: "sideband_error" }));
    socket.on("close", (code) => {
      if (session.socket !== socket) return; // superseded socket
      session.controller.record({ kind: "sideband_closed", code: String(code) });
      session.socket = null;
      if (session.status !== "connected") {
        session.sidebandStatus = "closed";
        return;
      }
      if (session.reconnectAttempts >= this.maxReconnects) {
        session.sidebandStatus = "failed";
        return;
      }
      session.reconnectAttempts += 1;
      session.sidebandStatus = "reconnecting";
      const delay = 500 * session.reconnectAttempts;
      setTimeout(() => {
        if (session.status === "connected") this.openSideband(session);
      }, delay).unref();
    });
  }

  private send(session: VoiceSession, event: Record<string, unknown>): boolean {
    const socket = session.socket;
    if (session.status === "ended" || !socket || socket.readyState !== 1 /* OPEN */) {
      session.controller.record({ kind: "sideband_send_dropped", code: String(event.type ?? "") });
      return false;
    }
    socket.send(JSON.stringify(event));
    return true;
  }

  recordClientAudio(session: VoiceSession, raw: unknown): void {
    const parsed = ClientAudioSchema.safeParse(raw);
    if (!parsed.success) throw new VoiceError("INVALID_CLIENT_AUDIO", 400);
    session.clientAudio = { ...parsed.data, atMs: this.now() - session.createdAt };
    session.telemetry?.event({ kind: "speech_filter", status: parsed.data.speechGate ? "active" : "inactive" });
    if (parsed.data.automated !== undefined) session.telemetry?.event({ kind: "caller", status: parsed.data.automated ? "synthetic" : "human" });
    session.controller.record({
      kind: "client_audio",
      code: `tracks:${parsed.data.liveAudioTracks}/${parsed.data.audioTracks} pcs:${parsed.data.peerConnections} agc:${parsed.data.settings.autoGainControl}`,
    });
  }

  /**
   * Deliberate typed input of the first name (on-screen field). Runs through the
   * shared executor with typed evidence and a server-generated call ID. The
   * value is still only a proposal; the model is asked to read it back.
   */
  async proposeTyped(session: VoiceSession, raw: unknown) {
    if (session.saved) throw new VoiceError("NOT_AVAILABLE_HERE", 409); // Saved applications are edited through their own API.
    if (session.status === "ended" || session.status === "failed") throw new VoiceError("SESSION_ENDED", 409);
    const parsed = TypedProposalSchema.safeParse(raw);
    if (!parsed.success) throw new VoiceError("INVALID_TYPED_VALUE", 400);
    const fieldId = "applicant.first_name";
    const normalized = normalizeFieldValue(fieldId, parsed.data.value) ?? parsed.data.value;
    const { result, event } = await this.opts.execute({
      scope: session.scope,
      toolName: "propose_answers",
      rawArguments: { expectedVersion: parsed.data.expectedVersion, answers: [{ fieldId, value: parsed.data.value }] },
      toolCallId: `ui_${randomUUID()}`,
      turn: { turnId: "ui", responseId: null, userTurnSeq: session.controller.tracker.currentUserTurnSeq, stale: false },
      evidence: { kind: "typed", value: normalized },
    });
    session.controller.record({ kind: "typed_proposal", status: event.outcome, ...(event.code ? { code: event.code } : {}), version: event.versionAfter });
    if (result.ok && !result.replayed) {
      const proposalId = (result.data as { proposals?: { proposalId: string }[] }).proposals?.[0]?.proposalId ?? "";
      this.send(session, {
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "system",
          content: [
            {
              type: "input_text",
              text: `The user typed the applicant's first name on screen: "${normalized}". It is a PENDING proposal (proposalId ${proposalId}), not confirmed. Current application state version: ${result.version}. Read it back (spell it) and ask the user to confirm.`,
            },
          ],
        },
      });
      session.controller.requestUiFollowUp();
    }
    return result;
  }

  recordClientMetric(session: VoiceSession, raw: unknown): void {
    const parsed = ClientMetricSchema.safeParse(raw);
    if (!parsed.success) throw new VoiceError("INVALID_METRIC", 400);
    session.telemetry?.clientMetric(parsed.data);
    session.clientMetrics.push({ ...parsed.data, atMs: this.now() - session.createdAt });
    if (session.clientMetrics.length > 400) session.clientMetrics.shift();
  }

  /**
   * Explicit on-screen confirmation by the user (the value is visible next to
   * the button). Runs through the shared executor with ui_click evidence and a
   * server-generated call ID; the model is informed afterwards.
   */
  async confirmOnScreen(session: VoiceSession, raw: unknown) {
    if (session.saved) throw new VoiceError("NOT_AVAILABLE_HERE", 409);
    if (session.status === "ended" || session.status === "failed") throw new VoiceError("SESSION_ENDED", 409);
    const parsed = ScreenConfirmationSchema.safeParse(raw);
    if (!parsed.success) throw new VoiceError("INVALID_CONFIRMATION", 400);
    const state = await this.opts.repo.getState(session.scope.sessionId);
    const fieldId =
      Object.values(state?.answers ?? {}).find((a) => a.proposed?.proposalId === parsed.data.proposalId)?.fieldId ??
      "applicant.first_name";
    const { result, event } = await this.opts.execute({
      scope: session.scope,
      toolName: "confirm_answers",
      rawArguments: { expectedVersion: parsed.data.expectedVersion, confirmations: [{ proposalId: parsed.data.proposalId, fieldId }] },
      toolCallId: `ui_${randomUUID()}`,
      turn: { turnId: "ui", responseId: null, userTurnSeq: session.controller.tracker.currentUserTurnSeq, stale: false },
      evidence: { kind: "ui_click" },
    });
    session.controller.record({
      kind: "screen_confirmation",
      status: event.outcome,
      ...(event.code ? { code: event.code } : {}),
      version: event.versionAfter,
    });
    if (result.ok && !result.replayed) {
      this.send(session, {
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "system",
          content: [
            {
              type: "input_text",
              text: `The user confirmed ${fieldId} on screen. It is now confirmed. Current application state version: ${result.version}. Do not ask to confirm it again.`,
            },
          ],
        },
      });
    }
    return result;
  }

  /**
   * The page saved a change on screen. Only a hint: the server reads the
   * application itself. Stops what is being said, because it may be outdated,
   * and lets the assistant go on from the current state.
   */
  applicationChanged(session: VoiceSession): void {
    if (!session.saved) throw new VoiceError("NOT_AVAILABLE_HERE", 409);
    if (session.status === "connected") void session.controller.applicationChanged();
  }

  /** The user holds the talk button. */
  interrupt(session: VoiceSession, reason: "push_to_talk" | "barge_in" = "push_to_talk"): void {
    if (session.status === "connected") session.controller.interruptNow(reason);
  }

  /** The user asked on the page to hear the current question again. Changes nothing in the application. */
  repeatQuestion(session: VoiceSession): void {
    if (!session.saved) throw new VoiceError("NOT_AVAILABLE_HERE", 409);
    if (session.status !== "connected") return;
    session.saved.conversation.retry();
    session.controller.requestUiFollowUp({ interrupt: true });
  }

  /** Ends the database permission. Retried, because a command may hold the application for a moment. */
  private async release(saved: OpenApplication): Promise<boolean> {
    for (let i = 0; i < 3; i++) {
      try {
        await saved.end();
        return true;
      } catch {
        await new Promise((r) => setTimeout(r, 200 * (i + 1)));
      }
    }
    return false; // It still expires by itself.
  }

  async end(session: VoiceSession, reason: string): Promise<void> {
    if (session.status === "ended") return;
    const hadCall = session.callId !== null && session.status === "connected";
    session.status = "ended";
    session.endReason = reason;
    session.endedAt = this.now();
    session.sidebandStatus = "closed";
    session.controller.close();
    const socket = session.socket;
    session.socket = null;
    socket?.close();
    session.controller.record({ kind: "session_ended", reason });
    if (session.saved) session.controller.record({ kind: "binding_ended", status: (await this.release(session.saved)) ? "ok" : "failed" });
    if (hadCall && this.opts.api && session.callId) {
      try {
        await this.opts.api.hangup(session.callId);
        session.controller.record({ kind: "call_hangup" });
      } catch (err) {
        const status = (err as { status?: unknown })?.status;
        // 404: the call already ended (e.g. the browser closed its peer
        // connection first, which terminates the WebRTC call).
        if (status === 404) session.controller.record({ kind: "call_already_ended" });
        else session.controller.record({ kind: "call_hangup_failed", ...(typeof status === "number" ? { code: String(status) } : {}) });
      }
    }
    this.opts.onEnded?.({
      savedApplication: session.saved !== null, endReason: session.endReason, audio: describeAudioConfig(this.opts.config), clientAudio: session.clientAudio,
      inputTurns: session.controller.inputTurns({ all: true }), timeline: session.controller.timeline, clientMetrics: session.clientMetrics,
    });
  }

  async sweep(): Promise<void> {
    const now = this.now();
    for (const [id, session] of this.sessions) {
      if ((session.status === "created" || session.status === "connecting" || session.status === "connected") && now > session.expiresAt) {
        await this.end(session, "expired");
      }
      if (session.saved && session.status === "created" && now - session.createdAt > UNUSED_APPLICATION_SESSION_MS) await this.end(session, "never_connected");
      if (session.endedAt !== null && now - session.endedAt > this.retainEndedMs) {
        this.sessions.delete(id);
        await this.opts.repo.deleteSession(id);
      }
    }
  }

  async shutdown(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    await Promise.all([...this.sessions.values()].map((s) => this.end(s, "server_shutdown")));
  }

  /** Browser-safe snapshot: backend state only. No secrets, tokens or transcripts. */
  async snapshot(session: VoiceSession) {
    const state = session.saved ? null : await this.opts.repo.getState(session.scope.sessionId);
    const events = session.saved ? [] : await this.opts.repo.listEvents(session.scope.sessionId, 30);
    return {
      session: {
        sessionId: session.scope.sessionId,
        applicationId: session.scope.applicationId,
        status: session.status,
        endReason: session.endReason,
        sidebandStatus: session.sidebandStatus,
        reconnectAttempts: session.reconnectAttempts,
        model: this.opts.config.model,
        voice: this.opts.config.voice,
        turnDetection: this.opts.config.turnDetection,
        expiresAt: new Date(session.expiresAt).toISOString(),
        appBuild: APP_BUILD,
        audio: describeAudioConfig(this.opts.config),
        providerAudio: session.controller.providerAudio,
        providerSession: session.controller.providerSession,
        clientAudio: session.clientAudio,
      },
      inputTurns: session.controller.inputTurns(),
      /** Saved application: what the conversation is about. Values are read by the page through its own API. */
      conversation: session.saved?.conversation.snapshot() ?? null,
      application: state
        ? {
            version: state.version,
            updatedAt: state.updatedAt,
            fields: Object.values(state.answers).map((a) => ({
              fieldId: a.fieldId,
              label: getFieldDefinition(a.fieldId)?.label ?? a.fieldId,
              status: a.status,
              proposed: a.proposed
                ? {
                    proposalId: a.proposed.proposalId,
                    value: a.proposed.value,
                    presentation: a.proposed.presentation,
                    createdVersion: a.proposed.createdVersion,
                    evidence: a.proposed.evidence ?? null,
                  }
                : null,
              confirmed: a.confirmed
                ? { proposalId: a.confirmed.proposalId, value: a.confirmed.value, confirmedVersion: a.confirmed.confirmedVersion }
                : null,
            })),
          }
        : null,
      executionEvents: events,
      timeline: session.controller.timeline.slice(-80),
      clientMetrics: session.clientMetrics.slice(-40),
    };
  }
}
