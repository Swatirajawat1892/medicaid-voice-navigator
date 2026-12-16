import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { type AnyExportedSpan, SpanType } from "@mastra/core/observability";
import { createTool } from "@mastra/core/tools";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { reportLosses } from "@/observability";
import { SafeLogger } from "@/observability/logging";
import { clean, cleanLog, cleanMetric, cleanSpan, FIELDS, SafeExporter } from "@/observability/sanitization";
import { knownCode, registerVocabulary, setFormNames } from "@/observability/vocabulary";
import { Collector, FORM, observe, settle, voiceCall } from "./helpers";

/** TASK-OBS-001. SYNTHETIC data: invented people and invented credentials. */
const SECRETS = {
  first: "Zebulon", last: "Quackenbush", address: "4711 Invented Avenue", phone: "(614) 555-0177", born: "03/14/1988", email: "zeb@example.org", ssn: "987-65-4320", income: "1234.56", health: "insulin dependent",
  key: "sk-invented-1234567890", url: "postgresql://navigator:invented@localhost:5433/x", token: "Zm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9v", words: "my son was born in March",
};
const leaks = (stored: string) => Object.entries(SECRETS).filter(([, v]) => stored.toLowerCase().includes(v.toLowerCase())).map(([k]) => k);
let o: ReturnType<typeof observe> | null = null;
afterEach(() => { o?.stop(); o = null; vi.restoreAllMocks(); });

describe("the allowlist", () => {
  it("accepts no free text under any allowed key", () => {
    setFormNames(FORM);
    for (const key of Object.keys(FIELDS)) for (const value of Object.values(SECRETS)) expect(JSON.stringify(clean({ [key]: value }).data), `${key}: ${value}`).not.toContain(value);
  });
  it("drops unknown keys, nested objects and impossible numbers, and counts them", () => {
    expect(clean({ answer: "Maria", transcript: "x", code: { a: 1 }, durationMs: Number.NaN, applicationRevision: 42, fieldId: undefined })).toEqual({ data: { applicationRevision: 42 }, rejected: 4 });
    expect(clean(null)).toEqual({ data: {}, rejected: 0 });
    expect(clean("Maria")).toEqual({ data: {}, rejected: 0 });
  });
  it("keeps listed codes only, also in combined ones", () => {
    expect(knownCode("clarify_limit:low_confidence")).toBe("clarify_limit:low_confidence");
    expect(knownCode("letters_uncertain: the name (ask them to spell it)")).toBe("letters_uncertain");
    expect(knownCode("Zebulon")).toBe("unlisted");
  });
  it("can be extended by another module, with fixed words only", () => {
    registerVocabulary({ codes: ["test_only_reason", "free text with spaces", "1234567890"], events: ["confirmation.test_only"] });
    expect(knownCode("test_only_reason")).toBe("test_only_reason");
    expect(knownCode("free text with spaces")).toBe("unlisted");
    expect(knownCode("1234567890")).toBe("unlisted");
  });
  it("rebuilds spans without input, output, request context, instructions, error texts and stacks", () => {
    const span = {
      id: "a".repeat(16), traceId: "b".repeat(32), name: `agent run: ${SECRETS.first}`, type: SpanType.AGENT_RUN, startTime: new Date(0), isEvent: false, isRootSpan: true,
      entityType: "agent", entityId: SECRETS.first, entityName: SECRETS.last, input: SECRETS, output: { text: SECRETS.words }, requestContext: SECRETS, inputPreview: SECRETS.words, tags: [SECRETS.first],
      attributes: { instructions: SECRETS.words, prompt: SECRETS.words, model: "gpt-5.4-mini", tools: [SECRETS], parameters: { headers: { authorization: SECRETS.key } }, usage: { inputTokens: 5, raw: SECRETS } },
      metadata: { resourceId: SECRETS.email, threadId: SECRETS.phone, ...SECRETS, code: SECRETS.first }, errorInfo: { message: SECRETS.words, stack: SECRETS.address, id: "AGENT_GENERATE_FAILED", name: "Error", details: SECRETS },
    } as unknown as AnyExportedSpan;
    const safe = cleanSpan(span);
    expect(leaks(JSON.stringify(safe))).toEqual([]);
    expect(safe).toMatchObject({ name: "agent_run", attributes: { model: "gpt-5.4-mini", usage: { inputTokens: 5 } }, metadata: { code: "unlisted" }, errorInfo: { id: "AGENT_GENERATE_FAILED", name: "Error", message: "unlisted" } });
    expect("input" in safe || "output" in safe || "requestContext" in safe).toBe(false);
  });
  it("cleans logs, metric labels and cost details, and refuses foreign metrics", () => {
    const log = cleanLog({ logId: "1", timestamp: new Date(0), level: "error", message: `Tool failed with ${SECRETS.words}`, data: { ...SECRETS, error: Object.assign(new Error(SECRETS.words), { id: "TOOL_FAILED" }) }, metadata: SECRETS, tags: [SECRETS.first], correlationContext: { userId: SECRETS.email, resourceId: SECRETS.phone, entityId: SECRETS.first } });
    expect(log).toMatchObject({ message: "mastra.framework", data: { errorId: "TOOL_FAILED", errorName: "Error" } });
    const metric = cleanMetric({ metricId: "1", timestamp: new Date(0), name: "tool_call", value: 1, labels: { tool: SECRETS.first, status: "executed", sessionId: "vs_1", name: SECRETS.last }, metadata: SECRETS, costContext: { provider: SECRETS.first, model: SECRETS.last, costMetadata: SECRETS } })!;
    expect(metric.labels).toEqual({ tool: "unlisted", status: "executed" });
    expect(leaks(JSON.stringify([log, metric]))).toEqual([]);
    expect(cleanMetric({ metricId: "1", timestamp: new Date(0), name: "mastra_model_total_input_tokens", value: 1, labels: {}, costContext: { provider: "openai", model: "gpt-5.4-mini", estimatedCost: 0.01, costMetadata: SECRETS } })!.costContext).toEqual({ provider: "openai", model: "gpt-5.4-mini", estimatedCost: 0.01, costUnit: "USD", costMetadata: { source: "estimated_from_list_prices" } });
    expect(cleanMetric({ metricId: "1", timestamp: new Date(0), name: SECRETS.first, value: 1, labels: {} })).toBeNull();
  });
});

describe("native agent tracing", () => {
  it("shows the run, the model and the tool, without prompts, messages, arguments or results", async () => {
    o = observe();
    const usage = { inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 3, text: 3, reasoning: 0 } };
    let call = 0;
    const stream = (parts: unknown[]) => new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } });
    const model = {
      specificationVersion: "v3", provider: "openai", modelId: "gpt-5.4-mini", supportedUrls: {},
      doGenerate: async () => { throw new Error("not used"); },
      doStream: async () => ({
        stream: stream(call++ === 0
          ? [{ type: "stream-start", warnings: [] }, { type: "tool-call", toolCallId: "call_1", toolName: "propose_answer", input: JSON.stringify({ value: SECRETS.first }) }, { type: "finish", finishReason: { unified: "tool-calls" }, usage }]
          : [{ type: "stream-start", warnings: [] }, { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: `I have ${SECRETS.first} ${SECRETS.last}.` }, { type: "text-end", id: "t" }, { type: "finish", finishReason: { unified: "stop" }, usage }]),
      }),
    };
    const ran: unknown[] = [];
    const propose_answer = createTool({ id: "propose_answer", description: SECRETS.words, inputSchema: z.object({ value: z.string() }), outputSchema: z.any(), execute: async (i) => { ran.push(i); return { saved: SECRETS.address }; } });
    const agent = new Agent({ id: "saved-application-assistant", name: "x", instructions: `Secret instructions ${SECRETS.health}`, model: model as never, tools: { propose_answer } });
    new Mastra({ agents: { agent }, observability: o.observability, logger: new SafeLogger("error") });
    const r = await agent.stream(`I am ${SECRETS.first} ${SECRETS.last}, ${SECRETS.address}, ${SECRETS.ssn}`);
    expect(await r.text).toContain(SECRETS.first); // the run itself is unchanged
    expect(ran).toEqual([{ value: SECRETS.first }]);
    await settle();
    const c = o.collector;
    expect(c.ended.map((s) => s.type)).toEqual(expect.arrayContaining(["agent_run", "model_generation", "tool_call"]));
    expect(c.ended.find((s) => s.type === "tool_call")).toMatchObject({ name: "tool_call: propose_answer" });
    expect(c.values("mastra_tool_duration_ms")).toHaveLength(1);
    expect(leaks(c.everything)).toEqual([]);
    expect(c.everything).not.toContain("Secret instructions");
  });
});

describe("voice tracing", () => {
  it("contains none of the words, answers or names of a call", async () => {
    o = observe();
    const t = await voiceCall(o.signals);
    await t.replies("Welcome. Are you the contact person for this application, an authorized representative, or someone helping to fill it out?");
    await t.says("I'm helping someone.");
    await t.replies(null, { tool: ["propose_answer", { value: "helper" }] });
    for (const answer of ["No.", "No."]) {
      await t.replies(t.line());
      await t.says("Yes, that's correct.");
      await t.replies(t.line());
      await t.says(answer);
    }
    await t.replies(t.line());
    await t.says("Yes, that's correct.");
    await t.replies(t.line());
    await t.says(`${SECRETS.first}.`);
    await t.replies(null, { tool: ["propose_answer", { value: SECRETS.first }] });
    await t.replies(t.line());
    await t.says(SECRETS.words);
    await t.says(SECRETS.ssn);
    t.c.record({ kind: "provider_error", code: SECRETS.key, reason: SECRETS.url });
    t.c.record({ kind: SECRETS.first, code: SECRETS.last });
    t.c.record({ kind: "session_ended", reason: SECRETS.token });
    await settle();
    expect(JSON.stringify(t.app.s.state)).toContain(SECRETS.first); // the answer really was given
    expect(o.collector.named("voice.turn").length).toBeGreaterThan(7);
    expect(leaks(o.collector.everything)).toEqual([]);
    for (const s of o.collector.ended) expect(s.input ?? s.output).toBeUndefined();
  });
});

describe("terminal log", () => {
  it("writes no framework text and no values", () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(((s: string) => { written.push(String(s)); return true; }) as never);
    const logger = new SafeLogger("debug");
    (logger as unknown as { logger: { warn: unknown; error: unknown } }).logger = { warn: (d: unknown, m: string) => written.push(JSON.stringify([d, m])), error: (d: unknown, m: string) => written.push(JSON.stringify([d, m])) } as never;
    (logger as { info(m: string, a: unknown): void }).info(`Provided arguments: ${SECRETS.first}`, SECRETS);
    logger.warn(`Provided arguments: ${SECRETS.first}`, SECRETS);
    logger.error(SECRETS.words, { error: new Error(SECRETS.address), key: SECRETS.key });
    logger.child().error(SECRETS.words);
    spy.mockRestore();
    expect(written).toHaveLength(3);
    expect(leaks(written.join("\n"))).toEqual([]);
  });
});

describe("the exporter gate", () => {
  const event = (id: string) => ({ type: "span_ended", exportedSpan: { id, traceId: "t", name: "voice.turn", type: "generic", startTime: new Date(), isEvent: false, isRootSpan: true } }) as never;
  it("drops instead of queueing without limit when storage hangs", async () => {
    const hanging = Object.assign(new Collector(), { exportTracingEvent: () => new Promise<void>(() => undefined) });
    const gate = new SafeExporter(hanging, 50);
    for (let i = 0; i < 500; i++) gate.onTracingEvent(event(String(i)));
    expect(gate.stats.dropped).toBe(450);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const losses = reportLosses(gate, { problems: { errors: 0, metadata: 0 } } as never);
    losses();
    losses(); // nothing new
    expect(warn.mock.calls).toEqual([["Observability: 450 events could not be recorded. The application is not affected."]]);
  });
  it("does not pass on failures while starting, flushing or stopping", async () => {
    const bad = Object.assign(new Collector(), { init: () => { throw new Error("x"); }, flush: async () => { throw new Error("x"); }, shutdown: async () => { throw new Error("x"); } });
    const gate = new SafeExporter(bad);
    expect(() => gate.init({} as never)).not.toThrow();
    await expect(gate.flush()).resolves.toBeUndefined();
    await expect(gate.shutdown()).resolves.toBeUndefined();
    expect(gate.stats.failed).toBe(3);
  });
});
