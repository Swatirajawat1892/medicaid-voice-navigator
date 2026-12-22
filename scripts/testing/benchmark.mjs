// The configurations of the model benchmark (docs/MODEL_BENCHMARKING.md), cheapest first, and which of them may be compared. Plain data.
// Everything that is not named here is the same in all of them: transcription, voice, turn detection, interruption, instructions,
// tools, confirmations.
const MINI = "gpt-realtime-2.1-mini", LARGE = "gpt-realtime-2.1";
/** The variables of the experiment. `effort` null: nothing is sent, as in the application today. */
export const VARIABLES = ["model", "effort", "context", "input"];
const config = (model, effort, context = "bounded", input = "audio") => ({ model, effort, context, input });

/** Bounded context, because by arithmetic nothing reaches the target without it. */
export const CONFIGS = {
  "mini-minimal": config(MINI, "minimal"),
  "mini-low": config(MINI, "low"),
  "mini-medium": config(MINI, "medium"),
  "large-minimal": config(LARGE, "minimal"),
  "large-low": config(LARGE, "low"),
  /** The application as it is. Not a new configuration, but what all others are measured against. */
  today: config(LARGE, null, "full"),
};
/** Order of the live runs. Not all of them are run: each one needs a reason from the one before, and the owner's approval. */
export const ORDER = ["mini-minimal", "mini-low", "mini-medium", "large-minimal", "large-low"];
/** The same configuration with one other value, for the later steps: context, then input. */
export const variant = (name, change) => ({ ...CONFIGS[name], ...change });
const VARIANTS = { full: { context: "full" }, text: { input: "text" } };
/** "mini-minimal", or with one other value "mini-minimal:full", "mini-minimal:text". Null: unknown. */
export function configOf(name) {
  const [base, change, ...more] = name.split(":");
  if (!Object.hasOwn(CONFIGS, base) || more.length || (change !== undefined && !Object.hasOwn(VARIANTS, change))) return null;
  return change === undefined ? CONFIGS[base] : variant(base, VARIANTS[change]);
}

/** The variables two configurations differ in. A missing effort is the provider's default, which is "low". */
export const differences = (a, b) => VARIABLES.filter((v) => (v === "effort" ? (a.effort ?? "low") !== (b.effort ?? "low") : a[v] !== b[v]));
/** The one variable a comparison is about. Anything else shows nothing about a single cause. */
export function comparedVariable(a, b) {
  const d = differences(a, b);
  if (d.length !== 1) throw new Error(d.length ? `not comparable: ${d.join(" and ")} differ` : "not comparable: nothing differs");
  return d[0];
}
export const COMPARISONS = [["mini-minimal", "mini-low"], ["mini-low", "mini-medium"], ["mini-minimal", "large-minimal"], ["mini-low", "large-low"], ["large-minimal", "large-low"], ["large-low", "today"]];

/** The settings of the voice server for a configuration. `effort` is left out, not emptied, when nothing is sent. */
export const settingsFor = (c) => ({ OPENAI_REALTIME_MODEL: c.model, ...(c.effort ? { OPENAI_REALTIME_REASONING: c.effort } : {}), VOICE_CONTEXT: c.context, VOICE_INPUT_MODE: c.input });

/**
 * Whether the provider used what was asked for. `events`: provider_session entries of the call.
 * "not_reported" is a problem as well: then the result cannot be put down to this configuration.
 */
export function notVerified(c, events) {
  const last = events.filter((e) => e.kind === "provider_session").at(-1);
  if (!last) return ["the provider reported no session configuration"];
  return [
    ...(last.status === "as_requested" ? [] : [`model: asked for ${c.model}, reported ${last.model ?? "nothing"}`]),
    ...(last.code === "as_requested" ? [] : [`effort: asked for ${c.effort ?? "the default (low)"}, reported ${last.effort ?? "nothing"}`]),
  ];
}

/**
 * What is reserved for a minute of a call: the limit for gpt-realtime-2.1, reduced by the price per token. Of the four prices that
 * count without a cache the one that is reduced least is used, rounded up. Deliberately high: expected costs are in `npm run benchmark:mock`.
 */
export function reservePerMinute(model, prices, limit = 0.3) {
  const p = prices.models[model], top = prices.models[LARGE];
  if (!p?.audio || !top?.audio) return limit;
  const ratio = Math.max(p.text.input / top.text.input, p.text.output / top.text.output, p.audio.input / top.audio.input, p.audio.output / top.audio.output);
  return Math.min(limit, Math.ceil(limit * ratio * 100 - 1e-9) / 100);
}
