import OpenAI from "openai";
import type { RealtimeSessionCreateRequest } from "openai/resources/realtime/realtime";
import WebSocket from "ws";

/**
 * Thin, typed wrappers over the documented Realtime endpoints (openai@7.74.0):
 * - POST /v1/realtime/calls (multipart sdp + session) -> SDP answer, Location: /v1/realtime/calls/{call_id}
 * - POST /v1/realtime/calls/{call_id}/hangup
 * - wss://api.openai.com/v1/realtime?call_id=... (sideband, Authorization header)
 * Upstream error bodies are never propagated; callers get stable codes.
 */
export interface RealtimeCallsApi {
  createCall(sdp: string, session: RealtimeSessionCreateRequest): Promise<{ answerSdp: string; callId: string }>;
  hangup(callId: string): Promise<void>;
  openSideband(callId: string): SidebandSocket;
}

export interface SidebandSocket {
  on(event: "open", cb: () => void): void;
  on(event: "message", cb: (data: WebSocket.RawData) => void): void;
  on(event: "close", cb: (code: number) => void): void;
  on(event: "error", cb: (err: Error) => void): void;
  send(data: string): void;
  close(): void;
  readonly readyState: number;
}

export class UpstreamError extends Error {
  constructor(public readonly code: "UPSTREAM_CALL_FAILED" | "UPSTREAM_NO_CALL_ID", public readonly status?: number) {
    super(code);
    this.name = "UpstreamError";
  }
}

export function createRealtimeCallsApi(apiKey: string): RealtimeCallsApi {
  const client = new OpenAI({ apiKey, timeout: 15_000, maxRetries: 0 });
  return {
    async createCall(sdp, session) {
      let response: Response;
      try {
        response = await client.realtime.calls.create({ sdp, session });
      } catch (err) {
        const status = err instanceof OpenAI.APIError ? err.status : undefined;
        throw new UpstreamError("UPSTREAM_CALL_FAILED", status);
      }
      const location = response.headers.get("location") ?? "";
      const callId = location.split("/").pop() ?? "";
      const answerSdp = await response.text();
      if (!/^[A-Za-z0-9_-]{4,128}$/.test(callId)) throw new UpstreamError("UPSTREAM_NO_CALL_ID", response.status);
      return { answerSdp, callId };
    },
    async hangup(callId) {
      await client.realtime.calls.hangup(callId);
    },
    openSideband(callId) {
      return new WebSocket(`wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(callId)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
    },
  };
}
