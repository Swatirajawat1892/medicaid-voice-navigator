import { registerApiRoute } from "@mastra/core/server";
import { VoiceError } from "../../integrations/realtime/voice-session-manager";
import { voiceSessions } from "../runtime";

/**
 * Voice session routes (outside Mastra's /api namespace). The browser reaches
 * them through the Next.js /voice-api rewrite. Every per-session route needs
 * the session token issued at creation (header x-voice-session-token).
 * Errors are stable codes only.
 */
const TOKEN_HEADER = "x-voice-session-token";

type Ctx = {
  req: { param(name: string): string | undefined; header(name: string): string | undefined; text(): Promise<string>; json(): Promise<unknown> };
  json(body: unknown, status?: number): Response;
};

async function guarded(c: Ctx, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof VoiceError) return c.json({ error: err.code }, err.httpStatus);
    return c.json({ error: "INTERNAL_ERROR" }, 500);
  }
}

const sessionOf = (c: Ctx) => voiceSessions.authorize(c.req.param("id") ?? "", c.req.header(TOKEN_HEADER));

export const voiceRoutes = [
  registerApiRoute("/voice/sessions", {
    method: "POST",
    handler: async (c) => guarded(c as unknown as Ctx, async () => c.json(await voiceSessions.create(), 201)),
  }),
  // A saved application. The single-use grant comes in the body, never in the address.
  registerApiRoute("/voice/application-sessions", {
    method: "POST",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => {
        let body: unknown;
        try {
          body = await c.req.json();
        } catch {
          return c.json({ error: "VOICE_ACCESS_DENIED" }, 403);
        }
        return c.json(await voiceSessions.createForApplication(body), 201);
      }),
  }),
  registerApiRoute("/voice/sessions/:id/application-changed", {
    method: "POST",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => {
        voiceSessions.applicationChanged(sessionOf(c as unknown as Ctx));
        return c.json({ ok: true });
      }),
  }),
  registerApiRoute("/voice/sessions/:id/repeat-question", {
    method: "POST",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => {
        voiceSessions.repeatQuestion(sessionOf(c as unknown as Ctx));
        return c.json({ ok: true });
      }),
  }),
  registerApiRoute("/voice/sessions/:id/interrupt", {
    method: "POST",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => {
        // "speech": the page heard the user talk over the assistant (barge-in); otherwise the talk button or pause.
        voiceSessions.interrupt(sessionOf(c as unknown as Ctx), c.req.query("reason") === "speech" ? "barge_in" : "push_to_talk");
        return c.json({ ok: true });
      }),
  }),
  registerApiRoute("/voice/sessions/:id/call", {
    method: "POST",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => {
        const session = sessionOf(c as unknown as Ctx);
        const answer = await voiceSessions.startCall(session, await c.req.text());
        return new Response(answer, { status: 201, headers: { "Content-Type": "application/sdp" } });
      }),
  }),
  registerApiRoute("/voice/sessions/:id/state", {
    method: "GET",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => c.json(await voiceSessions.snapshot(sessionOf(c as unknown as Ctx)))),
  }),
  registerApiRoute("/voice/sessions/:id/client-metrics", {
    method: "POST",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => {
        const session = sessionOf(c as unknown as Ctx);
        let body: unknown;
        try {
          body = await c.req.json();
        } catch {
          return c.json({ error: "INVALID_METRIC" }, 400);
        }
        voiceSessions.recordClientMetric(session, body);
        return c.json({ ok: true });
      }),
  }),
  registerApiRoute("/voice/sessions/:id/confirm", {
    method: "POST",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => {
        const session = sessionOf(c as unknown as Ctx);
        let body: unknown;
        try {
          body = await c.req.json();
        } catch {
          return c.json({ error: "INVALID_CONFIRMATION" }, 400);
        }
        return c.json(await voiceSessions.confirmOnScreen(session, body));
      }),
  }),
  registerApiRoute("/voice/sessions/:id/propose", {
    method: "POST",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => {
        const session = sessionOf(c as unknown as Ctx);
        let body: unknown;
        try {
          body = await c.req.json();
        } catch {
          return c.json({ error: "INVALID_TYPED_VALUE" }, 400);
        }
        return c.json(await voiceSessions.proposeTyped(session, body));
      }),
  }),
  registerApiRoute("/voice/sessions/:id/client-audio", {
    method: "POST",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => {
        const session = sessionOf(c as unknown as Ctx);
        let body: unknown;
        try {
          body = await c.req.json();
        } catch {
          return c.json({ error: "INVALID_CLIENT_AUDIO" }, 400);
        }
        voiceSessions.recordClientAudio(session, body);
        return c.json({ ok: true });
      }),
  }),
  registerApiRoute("/voice/sessions/:id/end", {
    method: "POST",
    handler: async (c) =>
      guarded(c as unknown as Ctx, async () => {
        await voiceSessions.end(sessionOf(c as unknown as Ctx), "client_end");
        return c.json({ ok: true });
      }),
  }),
];
