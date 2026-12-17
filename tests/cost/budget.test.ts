import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { limitsFrom, openPaidRun, PaidRun, PAID_DEFAULTS, paidLedgerFile, readLedger, spent } from "@/cost/budget";
import { paidTestUsd } from "@/cost/report";

/** TASK-COST-001. Nothing here can reach a provider: only the gate in front of the paid scripts is tested. */
let file: string, now: number;
beforeEach(() => { file = path.join(mkdtempSync(path.join(tmpdir(), "paid-")), "ledger.jsonl"); now = Date.UTC(2026, 0, 2); });
const run = (o: Partial<typeof PAID_DEFAULTS> = {}) => new PaidRun({ script: "test", file, now: () => now, limits: { ...PAID_DEFAULTS, maxUsd: 1, usdPerMinute: 0.1, ...o } });
const code = (f: () => unknown) => { try { f(); } catch (e) { return (e as { code: string }).code; } return "no error"; };

describe("limits of paid runs", () => {
  it("starts nothing beyond the budget", () => {
    const r = run();
    r.begin(6);
    expect(code(() => r.begin(6))).toBe("BUDGET_REACHED");
    expect(readLedger(file)).toHaveLength(1);
  });
  it("gives back what a short call did not use, and counts what a long one used in excess", () => {
    const r = run(), a = r.begin(6);
    now += 60_000;
    r.end(a);
    expect(r.usd).toBeCloseTo(0.1, 10);
    r.begin(1);
    now += 5 * 60_000;
    expect(r.usd).toBeCloseTo(0.6, 10); // still running, reserved for one minute
    expect(code(() => r.begin(5))).toBe("BUDGET_REACHED");
  });
  it("limits calls, time, repetitions and speech for the caller", () => {
    expect(code(() => { const r = run({ maxCalls: 1 }); r.begin(1); r.begin(1); })).toBe("CALL_LIMIT");
    expect(code(() => run().begin(1, { retry: true }))).toBe("RETRY_LIMIT");
    const twice = run({ maxRetries: 1 });
    twice.begin(1, { retry: true });
    expect(code(() => twice.begin(1, { retry: true }))).toBe("RETRY_LIMIT");
    expect(code(() => run({ maxUsd: 0.001 }).tts("x".repeat(1000)))).toBe("BUDGET_REACHED");
    const slow = run({ maxMinutes: 1 });
    now += 60_000;
    expect(code(() => slow.begin(1))).toBe("TIME_LIMIT");
  });
  it("counts other runs of the last 24 hours, also ones that never ended", () => {
    run({ maxUsdPerDay: 1 }).begin(8);
    expect(code(() => run({ maxUsdPerDay: 1 }).begin(3))).toBe("DAILY_BUDGET_REACHED");
    now += 25 * 3_600_000;
    expect(code(() => run({ maxUsdPerDay: 1 }).begin(3))).toBe("no error");
  });
  it("keeps the costs of caller, assistant and evaluation apart", () => {
    const r = run();
    r.end(r.begin(1, { component: "evaluation" }), 0.25);
    r.end(r.begin(1), 0.5);
    r.tts("x".repeat(100));
    expect(paidTestUsd(readLedger(file), new Date(0))).toEqual({ evaluation: 0.25, assistant_and_transcription: 0.5, synthetic_caller: 0.003 });
    expect(spent(readLedger(file), new Date(0))).toBeCloseTo(0.753, 10);
    r.end("unknown");
    expect(Object.keys(readLedger(file)[0]!).sort()).toEqual(["at", "component", "id", "script", "state", "usd"]);
  });
});

describe("approval", () => {
  const open = (argv: string[], env = {}) => {
    const said: string[] = [];
    let left: number | null = null;
    let r: PaidRun | null = null;
    try { r = openPaidRun({ script: "test", scenarios: [{ id: "A", title: "one call", calls: 1, minutes: 10 }], argv, env, file, say: (t) => said.push(t), exit: (c) => { left = c; throw new Error("exit"); } }); } catch { /* left */ }
    return { left, r, text: said.join("\n") };
  };
  it("needs both flags, and otherwise only says what it would cost", () => {
    for (const argv of [[], ["--paid"], ["--max-usd=5"], ["--paid", "--max-usd=0"]]) {
      const o = open(argv);
      expect(o.left).toBe(2);
      expect(o.text).toContain("Nothing was started");
      expect(o.text).toContain("Estimated maximum: $3.00");
      expect(o.text).toContain("not a billing limit");
    }
    expect(open(["--paid", "--max-usd=5"])).toMatchObject({ left: null });
  });
  it("cannot be given by the environment, and refuses nonsense", () => {
    expect(open(["--paid"], { PAID_TESTS_MAX_USD: "50", MAX_USD: "50" }).left).toBe(2);
    expect(open(["--paid", "--max-usd=lots"]).left).toBe(2);
    expect(limitsFrom(["--max-usd=2", "--max-retries=2"], { PAID_TESTS_MAX_CALLS: "3", PAID_TESTS_MAX_USD_PER_DAY: "1" })).toMatchObject({ maxUsd: 2, maxRetries: 2, maxCalls: 3, maxUsdPerDay: 1 });
    expect(code(() => limitsFrom(["--max-retries=99"], {}))).toBe("INVALID_LIMIT");
    expect(PAID_DEFAULTS).toMatchObject({ maxUsd: 0, maxRetries: 0 });
  });
  it("is asked for in every script that can reach the provider, before it can", () => {
    const scripts = readdirSync("scripts", { recursive: true, encoding: "utf8" }).filter((f) => /\.(mjs|ts)$/.test(f)).map((f) => path.join("scripts", f));
    const paid = scripts.filter((f) => /from "openai"|api\.openai\.com|Start (voice|conversation)" \}\)/.test(readFileSync(f, "utf8")));
    expect(paid.length).toBe(8);
    for (const f of paid) {
      const s = readFileSync(f, "utf8"), gate = s.indexOf("openPaidRun({");
      expect(gate, f).toBeGreaterThan(0);
      for (const use of ["new OpenAI(", "new WebSocket(", "chromium.launch(", "speech.create("]) if (s.includes(use)) expect(gate, `${f}: ${use}`).toBeLessThan(s.indexOf(use));
      // This one makes no calls, only speech.
      expect(s, f).toContain(f.endsWith("generate-clips.mjs") ? "paid.tts(" : "paid.begin(");
    }
  });
  it("can be loaded by plain Node, as the scripts do", () => {
    expect(execFileSync(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(new URL("../../src/cost/budget.ts", import.meta.url).href)}); console.log(typeof m.openPaidRun)`], { encoding: "utf8" }).trim()).toBe("function");
  });
});

describe("isolation", () => {
  it("gives each checkout its own project, ports, volume and estimates", () => {
    const files = readdirSync(".").filter((f) => /^compose.*\.yaml$/.test(f)).map((f) => readFileSync(f, "utf8"));
    expect(files).toHaveLength(3);
    const ports = files.flatMap((s) => [...s.matchAll(/127\.0\.0\.1:(\d+):5432/g)].map((m) => m[1]));
    expect(ports).toHaveLength(6);
    expect(new Set(ports).size).toBe(6);
    const names = files.map((s) => /^name: (.+)$/m.exec(s)?.[1]);
    expect(new Set(names).size).toBe(3);
    expect(paidLedgerFile("/a")).not.toBe(paidLedgerFile("/b"));
    expect(paidLedgerFile()).toBe(path.join(process.cwd(), "data", "local", "paid-tests", "ledger.jsonl"));
  });
  it("runs without a key, so no test can cost money", () => expect(process.env.OPENAI_API_KEY).toBeUndefined());
});
