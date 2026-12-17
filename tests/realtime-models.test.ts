import { afterEach, describe, expect, it } from "vitest";
import { loadEnv, voiceConfigFromEnv } from "@/config/env";
import { compareSession, REASONING_EFFORTS, sameModel, supportsReasoning } from "@/config/realtime-models";
import { buildRealtimeSession } from "@/integrations/realtime/session-config";
import { VoiceSessionController } from "@/integrations/realtime/voice-session-controller";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { COMPARISONS, comparedVariable, CONFIGS, differences, notVerified, ORDER, settingsFor, variant } from "../scripts/testing/benchmark.mjs";
import { mustStop, notShown, SCENARIOS } from "../scripts/testing/live-scenarios.mjs";
import { simulatedCall } from "./context/simulated-call";
import { observe, settle, voiceCall } from "./observability/helpers";
import { memoryApplication } from "./voice/talk";

/** TASK-COST-003. MOCKED provider: which model and effort OpenAI really uses can only be seen in a live call. */
const MINI = "gpt-realtime-2.1-mini", LARGE = "gpt-realtime-2.1";
const session = (env: Record<string, string>) => buildRealtimeSession(voiceConfigFromEnv(loadEnv(env)), { instructions: "x" }) as unknown as Record<string, unknown>;

describe("settings", () => {
  it("nothing is sent unless it was asked for: the defaults are unchanged", () => {
    expect(session({})).not.toHaveProperty("reasoning");
    expect(session({}).model).toBe(LARGE);
    expect(voiceConfigFromEnv(loadEnv({}))).not.toHaveProperty("reasoningEffort");
  });
  it.each([MINI, LARGE])("%s takes every effort of the SDK", (model) => {
    for (const effort of REASONING_EFFORTS) expect(session({ OPENAI_REALTIME_MODEL: model, OPENAI_REALTIME_REASONING: effort })).toMatchObject({ model, reasoning: { effort } });
  });
  it("refuses efforts that do not exist, and models that are not known to take one", () => {
    expect(() => loadEnv({ OPENAI_REALTIME_REASONING: "none" })).toThrow("OPENAI_REALTIME_REASONING");
    for (const model of ["gpt-realtime", "gpt-realtime-1.5", "gpt-realtime-mini", "gpt-realtime-9"]) {
      expect(supportsReasoning(model)).toBe(false);
      expect(() => loadEnv({ OPENAI_REALTIME_MODEL: model, OPENAI_REALTIME_REASONING: "low" })).toThrow("not known to take a reasoning effort");
      expect(() => loadEnv({ OPENAI_REALTIME_MODEL: model })).not.toThrow();
    }
  });
});

describe("what the provider reports", () => {
  it("is compared, and silence is not agreement", () => {
    const asked = { model: MINI, reasoningEffort: "minimal" as const };
    expect(compareSession(asked, { model: `${MINI}-2026-09-01`, reasoning: { effort: "minimal" } })).toMatchObject({ modelAgreement: "as_requested", effortAgreement: "as_requested" });
    expect(compareSession(asked, { model: LARGE, reasoning: { effort: "low" } })).toMatchObject({ modelAgreement: "different", effortAgreement: "different" });
    expect(compareSession(asked, { model: MINI })).toMatchObject({ modelAgreement: "as_requested", effortAgreement: "not_reported" });
    expect(compareSession(asked, undefined)).toMatchObject({ modelAgreement: "not_reported", effortAgreement: "not_reported" });
    expect(compareSession({ model: LARGE }, { model: LARGE, reasoning: { effort: "low" } }).effortAgreement).toBe("as_requested"); // the documented default
    expect(compareSession({ model: LARGE }, { model: LARGE, reasoning: { effort: "high" } }).effortAgreement).toBe("different");
    expect([sameModel(LARGE, MINI), sameModel(MINI, LARGE), sameModel(`${LARGE}-2026-09-01`, LARGE)]).toEqual([false, false, false]);
  });
  function controller(requested?: { model: string; reasoningEffort?: "minimal" }) {
    const sent: Record<string, unknown>[] = [];
    const c = new VoiceSessionController({ ...(requested ? { requested } : {}), backend: { version: async () => 0, planResponse: () => ({ forced: false, response: { instructions: "Hello." } }), readBackIds: async () => [], onPlayback: async () => false, execute: async () => ({ output: {}, entry: {}, applied: true }), onCancelledCall: async () => undefined }, send: (e) => { sent.push(e); return true; }, clock: () => 0, gate: "guarded" } as ConstructorParameters<typeof VoiceSessionController>[0]);
    return { c, sent };
  }
  it("the effort goes with every reply as well, and only if there is one", async () => {
    for (const [requested, expected] of [[{ model: MINI, reasoningEffort: "minimal" as const }, { effort: "minimal" }], [{ model: LARGE }, undefined], [undefined, undefined]] as const) {
      const { c, sent } = controller(requested);
      c.requestGreeting();
      await c.idle();
      expect((sent.find((e) => e.type === "response.create")!.response as { reasoning?: unknown }).reasoning).toEqual(expected);
    }
  });
  it("is recorded once, and again only if it changes", async () => {
    const { c } = controller({ model: MINI, reasoningEffort: "minimal" });
    const created = { type: "session.created", session: { model: MINI, reasoning: { effort: "minimal" }, audio: { input: {} } } };
    await c.handle(created as never);
    await c.handle({ ...created, type: "session.updated" } as never);
    await c.handle({ type: "session.updated", session: { model: LARGE, reasoning: { effort: "minimal" } } } as never);
    const events = c.timeline.filter((e) => e.kind === "provider_session");
    expect(events.map((e) => [e.status, e.code, e.model, e.effort])).toEqual([["as_requested", "as_requested", MINI, "minimal"], ["different", "as_requested", LARGE, "minimal"]]);
    expect(events.map((e) => mustStop(e))).toEqual([null, `the provider uses another configuration: ${LARGE}, minimal`]);
    expect(c.providerSession).toMatchObject({ model: LARGE, modelAgreement: "different" });
  });
});

describe("in the traces", () => {
  let o: ReturnType<typeof observe> | null = null;
  afterEach(() => { o?.stop(); o = null; });
  it("requested and effective configuration are separate", async () => {
    o = observe();
    const t = await voiceCall(o.signals);
    t.c.record({ kind: "provider_session", status: "as_requested", code: "not_reported", model: LARGE, effort: "not_reported" });
    t.c.record({ kind: "session_ended", reason: "client_end" });
    await settle();
    expect(o.collector.named("voice.session")[0]!.metadata).toMatchObject({ model: LARGE, effectiveModel: LARGE, effectiveEffort: "not_reported", configAgreement: "not_reported" });
  });
});

describe("the experiment", () => {
  it("starts with the cheapest and compares one variable at a time", () => {
    expect(ORDER).toEqual(["mini-minimal", "mini-low", "mini-medium", "large-minimal", "large-low"]);
    expect(COMPARISONS.map(([a, b]) => comparedVariable(CONFIGS[a]!, CONFIGS[b]!))).toEqual(["effort", "effort", "model", "model", "effort", "context"]);
    expect(() => comparedVariable(CONFIGS["mini-minimal"]!, CONFIGS["large-low"]!)).toThrow("model and effort differ");
    expect(() => comparedVariable(CONFIGS["large-low"]!, variant("today", { context: "bounded" }))).toThrow("nothing differs"); // the default is "low"
    expect(comparedVariable(CONFIGS["mini-low"]!, variant("mini-low", { context: "full" }))).toBe("context");
    expect(comparedVariable(CONFIGS["mini-low"]!, variant("mini-low", { input: "text" }))).toBe("input");
    expect(differences(CONFIGS["mini-low"]!, variant("large-low", { context: "full", input: "text" }))).toEqual(["model", "context", "input"]);
  });
  it("every configuration is accepted by the application, and changes only its own settings", () => {
    const today = voiceConfigFromEnv(loadEnv(settingsFor(CONFIGS.today!)));
    expect(today).toEqual(voiceConfigFromEnv(loadEnv({}))); // what the application does without any setting
    for (const [name, c] of Object.entries(CONFIGS)) {
      const { model, reasoningEffort, ...rest } = voiceConfigFromEnv(loadEnv(settingsFor(c))) as ReturnType<typeof voiceConfigFromEnv> & { reasoningEffort?: string };
      const { model: _, ...same } = today;
      expect([name, model, reasoningEffort ?? null]).toEqual([name, c.model, c.effort]);
      expect(_).toBe(LARGE);
      expect(rest).toEqual(same); // voice, transcription, turn detection, noise, gate, interruption
    }
  });
  it("a result counts only for a configuration the provider confirmed", () => {
    const c = CONFIGS["mini-minimal"]!, event = (status: string, code: string, model = MINI, effort = "minimal") => [{ kind: "provider_session", status, code, model, effort }];
    expect(notVerified(c, event("as_requested", "as_requested"))).toEqual([]);
    expect(notVerified(c, event("as_requested", "not_reported", MINI, "not_reported"))).toEqual(["effort: asked for minimal, reported not_reported"]);
    expect(notVerified(c, event("different", "as_requested", LARGE))).toEqual([`model: asked for ${MINI}, reported ${LARGE}`]);
    expect(notVerified(c, [])).toEqual(["the provider reported no session configuration"]);
  });
  it("full context needs no references, but still no errors", async () => {
    const t = await simulatedCall({ context: "full", plan: confirmationPlan, app: memoryApplication(syntheticHousehold().scenario.state) }), events = (t.c as unknown as { timeline: { kind: string }[] }).timeline;
    expect(notShown(SCENARIOS.references, events, "full")).toEqual([]);
    expect(notShown(SCENARIOS.references, events, "bounded")).toHaveLength(4);
    expect(notShown(SCENARIOS.references, [...events, { kind: "provider_error", code: "x" } as never], "full")).toEqual(["provider error x"]);
  });
});
