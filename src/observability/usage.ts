import type { ProviderUsage, TokenUsage } from "./types";

const count = (o: unknown, key: string): number => {
  const v = (o as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
};

/** The audio part of the cached tokens. Undefined: not reported, and not to be derived from what was. */
function cachedAudioOf(details: unknown, cached: number): number | undefined {
  if (cached === 0) return 0;
  const has = (key: string) => typeof (details as Record<string, unknown> | null | undefined)?.[key] === "number";
  const text = count(details, "text_tokens"), audio = count(details, "audio_tokens"), image = count(details, "image_tokens");
  if (has("text_tokens") && has("audio_tokens")) return text + audio + image === cached ? audio : undefined;
  // One of the two is enough if it leaves a possible rest.
  if (has("audio_tokens") && audio + image <= cached) return audio;
  if (has("text_tokens") && text + image <= cached) return cached - text - image;
  return undefined;
}

function tokens(u: unknown): TokenUsage | null {
  if (!u || typeof u !== "object" || typeof (u as { input_tokens?: unknown }).input_tokens !== "number") return null;
  const { input_token_details: i, output_token_details: o } = u as Record<string, unknown>;
  const cached = count(i, "cached_tokens"), cachedAudio = cachedAudioOf((i as Record<string, unknown> | undefined)?.cached_tokens_details, cached);
  return {
    inputTokens: count(u, "input_tokens"), outputTokens: count(u, "output_tokens"),
    inputText: count(i, "text_tokens"), inputAudio: count(i, "audio_tokens"), cached, cachedAudio: cachedAudio ?? 0,
    outputText: count(o, "text_tokens"), outputAudio: count(o, "audio_tokens"),
    ...(typeof (u as { total_tokens?: unknown }).total_tokens === "number" ? { totalTokens: count(u, "total_tokens") } : {}),
    ...(cachedAudio === undefined ? { cacheSplit: "unknown" as const } : {}),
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
