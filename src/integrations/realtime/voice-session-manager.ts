import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { listWritableFields, getFieldDefinition } from "../../core/form-engine/field-catalog";
import type { Executor } from "../../core/harness/executor";
import type { ApplicationStateRepository } from "../../core/state/repository";
import type { TrustedScope } from "../../core/state/types";
import { type RealtimeCallsApi, type SidebandSocket, UpstreamError } from "./openai-calls";
import { buildRealtimeSession, type VoiceConfig } from "./session-config";
import { DEFAULT_GATE_POLICY, type VoiceMode } from "../../core/voice/input-gate";
import { VoiceSessionController } from "./voice-session-controller";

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
  | "INVALID_MODE"
  | "INVALID_LEVEL"
  | "WRONG_MODE"
  | "UPSTREAM_CALL_FAILED"
  | "UPSTREAM_NO_CALL_ID";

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
    kind: z.enum(["first_audible_after_speech_stopped", "interruption_to_silence"]),
    valueMs: z.number().min(0).max(60_000),
    responseId: z.string().max(64).regex(/^[A-Za-z0-9_-]*$/).optional(),
  })
  .strict();
export type ClientMetric = z.infer<typeof ClientMetricSchema> & { atMs: number };

export const CreateSessionSchema = z
  .object({ mode: z.enum(["hands_free", "push_to_talk"]).default("hands_free") })
  .strict();

export const InputLevelSchema = z
  .object({ itemId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/), levelDb: z.number().min(-160).max(10) })
  .strict();

export const PttSchema = z.object({ action: z.enum(["start", "stop"]) }).strict();

export const ScreenConfirmationSchema = z
  .object({ proposalId: z.string().min(1).max(64), expectedVersion: z.number().int().min(0) })
  .strict();

interface VoiceSession {
  scope: TrustedScope;
  mode: VoiceMode;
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
}

export interface VoiceSessionManagerOptions {
  repo: ApplicationStateRepository;
  execute: Executor;
  api: RealtimeCallsApi | null;
  config: VoiceConfig;
  now?: () => number;
  maxActiveSessions?: number;
  ttlMs?: number;
  retainEndedMs?: number;
  maxReconnects?: number;
}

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

  async create(raw: unknown = {}) {
    const parsedMode = CreateSessionSchema.safeParse(raw ?? {});
    if (!parsedMode.success) throw new VoiceError("INVALID_MODE", 400);
    const mode = parsedMode.data.mode;
    const active = [...this.sessions.values()].filter((s) => s.status !== "ended" && s.status !== "failed").length;
    if (active >= this.maxActive) throw new VoiceError("TOO_MANY_SESSIONS", 429);

    const sessionId = `vs_${randomUUID()}`;
    const scope: TrustedScope = { sessionId, applicationId: `app_${sessionId}`, actorId: DEMO_ACTOR_ID, channel: "voice" };
    await this.opts.repo.createSession(scope, listWritableFields().map((f) => f.fieldId));

    const token = randomBytes(32).toString("base64url");
    const createdAt = this.now();
    const session: VoiceSession = {
      scope,
      mode,
      tokenHash: hashToken(token),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      endedAt: null,
      status: "created",
      endReason: null,
      callId: null,
      socket: null,
      sidebandStatus: "idle",
      reconnectAttempts: 0,
      clientMetrics: [],
      controller: undefined as unknown as VoiceSessionController,
    };
    session.controller = new VoiceSessionController({
      scope,
      repo: this.opts.repo,
      execute: this.opts.execute,
      clock: () => this.now() - createdAt,
      send: (event) => this.send(session, event),
      mode,
      inputGate: this.opts.config.inputGate !== false,
      bargeIn: this.opts.config.bargeIn ?? "immediate",
      gatePolicy: { ...DEFAULT_GATE_POLICY, maxLevelDropDb: this.opts.config.levelGateDb ?? DEFAULT_GATE_POLICY.maxLevelDropDb },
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
      mode,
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
    const state = await this.opts.repo.getState(session.scope.sessionId);
    if (!state) throw new VoiceError("SESSION_NOT_FOUND", 404);
    try {
      const { answerSdp, callId } = await this.opts.api.createCall(offerSdp, buildRealtimeSession(this.opts.config, state, session.mode));
      session.callId = callId;
      session.status = "connected";
      session.controller.record({ kind: "call_created" });
      this.openSideband(session);
      return answerSdp;
    } catch (err) {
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
      // opening turn (AI disclosure + first question) once, never on reconnect.
      if (!isReconnect) {
        this.send(session, { type: "response.create" });
        session.controller.record({ kind: "greeting_requested" });
      }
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

  private send(session: VoiceSession, event: Record<string, unknown>): void {
    const socket = session.socket;
    if (!socket || socket.readyState !== 1 /* OPEN */) {
      session.controller.record({ kind: "sideband_send_dropped", code: String(event.type ?? "") });
      return;
    }
    socket.send(JSON.stringify(event));
  }

  /** Push-to-talk press/release (deliberate user interaction). */
  async pushToTalk(session: VoiceSession, raw: unknown): Promise<void> {
    if (session.status !== "connected") throw new VoiceError("SESSION_ENDED", 409);
    if (session.mode !== "push_to_talk") throw new VoiceError("WRONG_MODE", 409);
    const parsed = PttSchema.safeParse(raw);
    if (!parsed.success) throw new VoiceError("INVALID_MODE", 400);
    if (parsed.data.action === "start") await session.controller.pttStart();
    else await session.controller.pttStop();
  }

  /** Mic level of one VAD segment, measured in the browser (number only, no audio). */
  recordInputLevel(session: VoiceSession, raw: unknown): void {
    const parsed = InputLevelSchema.safeParse(raw);
    if (!parsed.success) throw new VoiceError("INVALID_LEVEL", 400);
    session.controller.onInputLevel(parsed.data.itemId, parsed.data.levelDb);
  }

  recordClientMetric(session: VoiceSession, raw: unknown): void {
    const parsed = ClientMetricSchema.safeParse(raw);
    if (!parsed.success) throw new VoiceError("INVALID_METRIC", 400);
    session.clientMetrics.push({ ...parsed.data, atMs: this.now() - session.createdAt });
    if (session.clientMetrics.length > 100) session.clientMetrics.shift();
  }

  /**
   * Explicit on-screen confirmation by the user (the value is visible next to
   * the button). Runs through the shared executor with ui_click evidence and a
   * server-generated call ID; the model is informed afterwards.
   */
  async confirmOnScreen(session: VoiceSession, raw: unknown) {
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

  async end(session: VoiceSession, reason: string): Promise<void> {
    if (session.status === "ended") return;
    const hadCall = session.callId !== null && session.status === "connected";
    session.status = "ended";
    session.endReason = reason;
    session.endedAt = this.now();
    session.sidebandStatus = "closed";
    const socket = session.socket;
    session.socket = null;
    socket?.close();
    session.controller.record({ kind: "session_ended", reason });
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
  }

  async sweep(): Promise<void> {
    const now = this.now();
    for (const [id, session] of this.sessions) {
      if ((session.status === "created" || session.status === "connecting" || session.status === "connected") && now > session.expiresAt) {
        await this.end(session, "expired");
      }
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
    const state = await this.opts.repo.getState(session.scope.sessionId);
    const events = await this.opts.repo.listEvents(session.scope.sessionId, 30);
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
        turnDetection: session.mode === "push_to_talk" ? "none (push-to-talk)" : this.opts.config.turnDetection,
        mode: session.mode,
        input: {
          gate: session.controller.controlled,
          bargeIn: session.controller.bargeInPolicy,
          noiseReduction: this.opts.config.noiseReduction ?? "off",
          vadThreshold: session.mode === "push_to_talk" ? null : this.opts.config.vadThreshold ?? null,
          vadSilenceMs: session.mode === "push_to_talk" ? null : this.opts.config.vadSilenceMs ?? null,
          vadPrefixMs: session.mode === "push_to_talk" ? null : this.opts.config.vadPrefixMs ?? null,
          rejectedInARow: session.controller.rejectedInARow,
          levelGateDb: session.mode === "push_to_talk" ? null : (this.opts.config.levelGateDb ?? DEFAULT_GATE_POLICY.maxLevelDropDb),
        },
        expiresAt: new Date(session.expiresAt).toISOString(),
      },
      application: state
        ? {
            version: state.version,
            updatedAt: state.updatedAt,
            fields: Object.values(state.answers).map((a) => ({
              fieldId: a.fieldId,
              label: getFieldDefinition(a.fieldId)?.label ?? a.fieldId,
              status: a.status,
              proposed: a.proposed
                ? { proposalId: a.proposed.proposalId, value: a.proposed.value, presentation: a.proposed.presentation, createdVersion: a.proposed.createdVersion }
                : null,
              confirmed: a.confirmed
                ? { proposalId: a.confirmed.proposalId, value: a.confirmed.value, confirmedVersion: a.confirmed.confirmedVersion }
                : null,
            })),
          }
        : null,
      executionEvents: events,
      timeline: session.controller.timeline.slice(-80),
      inputTurns: session.controller.inputTurns(20),
      clientMetrics: session.clientMetrics.slice(-40),
    };
  }
}
