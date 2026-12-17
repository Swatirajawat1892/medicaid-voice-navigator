import type { ProviderUsage, TokenUsage } from "./types";

const count = (o: unknown, key: string): number => {
  const v = (o as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
};

function tokens(u: unknown): TokenUsage | null {
  if (!u || typeof u !== "object" || typeof (u as { input_tokens?: unknown }).input_tokens !== "number") return null;
  const { input_token_details: i, output_token_details: o } = u as Record<string, unknown>;
  return {
    inputTokens: count(u, "input_tokens"), outputTokens: count(u, "output_tokens"),
    inputText: count(i, "text_tokens"), inputAudio: count(i, "audio_tokens"), cached: count(i, "cached_tokens"), cachedAudio: count((i as Record<string, unknown> | undefined)?.cached_tokens_details, "audio_tokens"),
    outputText: count(o, "text_tokens"), outputAudio: count(o, "audio_tokens"),
    ...(count(i, "cached_tokens") > 0 && !(i as Record<string, unknown>).cached_tokens_details ? { cacheSplitKnown: false } : {}),
  };
}

/** Takes only the token counts out of a Realtime event. The event itself, with its words, goes no further. */
export function providerUsage(event: { type: string; [k: string]: unknown }): ProviderUsage | null {
  if (event.type === "response.done") {
    const r = event.response as { id?: unknown; usage?: unknown } | undefined;
    const usage = tokens(r?.usage);
    return usage && typeof r?.id === "string" ? { for: "response", responseId: r.id, usage } : null;
  }
  if (event.type === "conversation.item.input_audio_transcription.completed") {
    const u = tokens(event.usage);
    // A transcript is text. The provider gives no breakdown of its output tokens.
    const usage = u && { ...u, outputText: u.outputTokens - u.outputAudio };
    return usage && typeof event.item_id === "string" ? { for: "transcription", itemId: event.item_id, usage } : null;
  }
  return null;
}
