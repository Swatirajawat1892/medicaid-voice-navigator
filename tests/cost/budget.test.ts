import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { limitsFrom, openPaidRun, PaidRun, PAID_DEFAULTS, paidLedgerFile, proposal, readLedger, spent } from "@/cost/budget";
import { paidTestUsd } from "@/cost/report";
import { canCost, reachableCode, scriptsThatCanCost } from "../../scripts/testing/discover.mjs";
import { PAID_SCRIPTS } from "../../scripts/testing/paid.mjs";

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

describe("a call whose end is not confirmed", () => {
  it("keeps its whole reservation, or its length if that is more, and this run starts nothing else", () => {
    const r = run(), a = r.begin(6);
    now += 60_000;
    r.settle(a, false);
    expect(r.usd).toBeCloseTo(0.6, 10);
    expect(code(() => r.begin(1))).toBe("CALL_NOT_ENDED");
    r.end(a); // too late: it cannot be given back any more
    expect(r.usd).toBeCloseTo(0.6, 10);
    expect(readLedger(file).at(-1)).toMatchObject({ state: "unconfirmed" });
    expect(r.summary()).toContain("1 calls whose end was NOT confirmed");
    const long = run({ maxUsdPerDay: 9 }), b = long.begin(1);
    now += 5 * 60_000;
    long.keep(b);
    expect(long.usd).toBeCloseTo(0.5, 10);
  });
  it("counts in full for every later run of the day", () => {
    const r = run();
    r.keep(r.begin(8));
    expect(code(() => run({ maxUsdPerDay: 1 }).begin(3))).toBe("DAILY_BUDGET_REACHED");
    expect(paidTestUsd(readLedger(file), new Date(0))).toEqual({ assistant_and_transcription: 0.8 });
  });
  it.each([["leaves", "process.exit(1)"], ["crashes", "throw new Error('x')"], ["is killed", "process.kill(process.pid, 'SIGKILL')"]])("keeps it when the script %s during the call", (_, how) => {
    const url = JSON.stringify(new URL("../../src/cost/budget.ts", import.meta.url).href);
    try { execFileSync(process.execPath, ["--input-type=module", "-e", `const { openPaidRun } = await import(${url}); const r = openPaidRun({ script: "test", scenarios: [], argv: ["--paid", "--max-usd=1"], env: {}, file: ${JSON.stringify(file)} }); r.begin(2); ${how}`], { stdio: "pipe" }); } catch { /* that is the case */ }
    expect(spent(readLedger(file), new Date(0))).toBeCloseTo(0.6, 10);
  });
  it("is settled by every script with the server's proof, or with the closed connection", () => {
    for (const f of readdirSync("scripts", { recursive: true, encoding: "utf8" }).filter((x) => x.endsWith(".mjs")).map((x) => path.join("scripts", x))) {
      const s = readFileSync(f, "utf8");
      if (!s.includes("paid.begin(")) continue;
      if (s.includes('ws.on("close", () => paid.end(')) continue;
      expect(s, f).toContain("callEnded(");
      expect(s, f).toContain("paid.settle(");
      expect(s, f).not.toContain("paid.end(");
    }
  });
});

describe("several scripts at once", () => {
  const budget = JSON.stringify(new URL("../../src/cost/budget.ts", import.meta.url).href);
  /** Own processes, started together. Each tries to reserve $1 three times. They call nothing. */
  const racer = (limits: object, start: number) => new Promise<string[]>((done, fail) => {
    const code = `const { PaidRun, PAID_DEFAULTS } = await import(${budget}); while (Date.now() < ${start}); const r = new PaidRun({ script: "race", file: ${JSON.stringify(file)}, limits: { ...PAID_DEFAULTS, usdPerMinute: 1, ...${JSON.stringify(limits)} } }); const out = []; for (let i = 0; i < 3; i++) try { r.begin(1); out.push("started"); } catch (e) { out.push(e.code); } console.log(JSON.stringify(out));`;
    execFile(process.execPath, ["--input-type=module", "-e", code], (e, out) => (e ? fail(e) : done(JSON.parse(out) as string[])));
  });
  it("never reserve more than the daily budget together", async () => {
    const start = Date.now() + 1500;
    const all = (await Promise.all(Array.from({ length: 8 }, () => racer({ maxUsd: 3, maxUsdPerDay: 5 }, start)))).flat();
    expect(all.filter((x) => x === "started")).toHaveLength(5);
    expect(all.filter((x) => x === "DAILY_BUDGET_REACHED")).toHaveLength(19);
    expect(spent(readLedger(file), new Date(0))).toBe(5);
    expect(existsSync(`${file}.lock`)).toBe(false);
  }, 30_000);
  it("start nothing while the lock stays or the estimates cannot be read", () => {
    writeFileSync(`${file}.lock`, "");
    const r = new PaidRun({ script: "test", file, lockWaitMs: 30, limits: { ...PAID_DEFAULTS, maxUsd: 1 } });
    expect(code(() => r.begin(1))).toBe("LEDGER_BUSY");
    expect(code(() => r.tts("hello"))).toBe("LEDGER_BUSY");
    expect(existsSync(file)).toBe(false);
    const other = `${file}2`;
    appendFileSync(other, '{"id":"a","usd":\n');
    expect(code(() => new PaidRun({ script: "test", file: other, limits: { ...PAID_DEFAULTS, maxUsd: 1 } }).begin(1))).toBe("LEDGER_DAMAGED");
  });
  it("do not count a refused call", () => {
    const r = run({ maxCalls: 1 });
    expect(code(() => r.begin(50))).toBe("BUDGET_REACHED");
    expect(code(() => r.begin(0))).toBe("INVALID_LIMIT");
    expect(code(() => r.begin(1))).toBe("no error");
  });
});

const MOCKED = path.join("scripts", "smoke", "ui-walkthrough.mjs");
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
    // Found by what they can do. Every one is a named live test, the one free script that is proven to be mocked below, or
    // the rehearsal route, which only redirects that address to this computer (tests/testing-policy.test.ts).
    const route = path.join("scripts", "testing", "fake-route.mjs");
    const paid = scriptsThatCanCost().filter((f) => f !== MOCKED && f !== route);
    expect(paid).toEqual(Object.values(PAID_SCRIPTS).sort());
    expect(scriptsThatCanCost()).toContain(MOCKED);
    if (scriptsThatCanCost().includes(route)) expect(readFileSync(route, "utf8")).toContain('host: "127.0.0.1"');
    for (const f of paid) {
      const s = readFileSync(f, "utf8"), gate = s.indexOf("openPaidRun({");
      expect(gate, f).toBeGreaterThan(0);
      for (const use of ["new OpenAI(", "new WebSocket(", "chromium.launch(", "speech.create("]) if (s.includes(use)) expect(gate, `${f}: ${use}`).toBeLessThan(s.indexOf(use));
      // This one makes no calls, only speech.
      expect(s, f).toContain(f.endsWith("generate-clips.mjs") ? "paid.tts(" : "paid.begin(");
    }
  });
  it("cannot be avoided by wording, a helper, or another way to load the library", () => {
    const browser = 'import { chromium } from "playwright-core";\n';
    for (const s of ['import OpenAI from "openai"', "const x = await import('openai')", 'require("openai/index")', "fetch(`https://api.openai.com/v1`)", 'new WebSocket("wss://eu.api.openai.com")', `${browser}page.getByRole("button", { name: /Start voice/ })`, `${browser}page.getByText("start conversation")`, `${browser}voicePage(page).start()`, `${browser}page.getByTestId("voice-start")`, "openPaidRun({})"]) expect(canCost(s), s).toBe(true);
    const files: Record<string, string> = { "scripts/a.mjs": 'import { go } from "./lib/b.mjs";', "scripts/lib/b.mjs": 'export * from "../c.mjs"; /* a * in a path: "x/*" */ import "openai";', "scripts/c.mjs": "" };
    const read = (f: string) => files[f] ?? "";
    expect(canCost(reachableCode("scripts/a.mjs", read))).toBe(true);
    expect(canCost(reachableCode("scripts/c.mjs", read))).toBe(false);
    expect(canCost(`${browser}page.goto("/application")`)).toBe(false);
  });
  it("is not needed by the walkthrough with a mocked provider, because it answers every voice request itself", () => {
    const s = readFileSync(MOCKED, "utf8"), start = s.search(/voicePage\(|Start (voice|conversation)|voice-start/);
    expect(start).toBeGreaterThan(0);
    for (const needed of ["page.addInitScript(mockProvider)", 'page.route("**/voice-api/**"', "window.RTCPeerConnection = class", "navigator.mediaDevices.getUserMedia = async"]) {
      expect(s.indexOf(needed), needed).toBeGreaterThan(0);
      expect(s.indexOf(needed), needed).toBeLessThan(start);
    }
    expect(s).toContain("localOnly(await chromium.launch(");
    expect(s).not.toMatch(/route\.(continue|fallback|fetch)|unroute|from "openai"|api\.openai\.com|_API_KEY|openPaidRun/);
    expect(readFileSync("scripts/testing/free.mjs", "utf8")).toContain('"ui-walkthrough"'); // so it runs behind the guard
  });
  it("makes every one of them stop and only show its cost when run without the flags", async () => {
    const env = { PATH: process.env.PATH ?? "", NODE_ENV: "test" as const }; // no key
    const results = await Promise.all(Object.values(PAID_SCRIPTS)
      .map((f) => new Promise<{ f: string; exit: unknown; out: string }>((done) => execFile(process.execPath, ["--import", "tsx", f], { env, timeout: 30_000 }, (e, out) => done({ f, exit: e?.code, out })))));
    for (const r of results) {
      expect(r.exit, r.f).toBe(2);
      expect(r.out, r.f).toContain("Nothing was started");
    }
  }, 60_000);
  it("names every limit that has to be raised", () => {
    const text = proposal("x", [{ id: "a", title: "t", calls: 24, minutes: 40 }], PAID_DEFAULTS);
    expect(text).toContain("--max-usd=12.00 --max-calls=24 --max-minutes=45");
    expect(text).toContain("More than the daily limit of $5.00");
  });
  it("can be loaded by plain Node, as the scripts do", () => {
    expect(execFileSync(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(new URL("../../src/cost/budget.ts", import.meta.url).href)}); console.log(typeof m.openPaidRun)`], { encoding: "utf8" }).trim()).toBe("function");
  });
});

describe("isolation", () => {
  it("gives each checkout its own project, ports, volume and estimates", () => {
    const files = readdirSync(".").filter((f) => /^compose.*\.yaml$/.test(f)).map((f) => readFileSync(f, "utf8"));
    expect(files.length).toBeGreaterThanOrEqual(5);
    const ports = files.flatMap((s) => [...s.matchAll(/127\.0\.0\.1:(\d+):5432/g)].map((m) => m[1]));
    expect(ports).toHaveLength(files.length * 2);
    expect(new Set(ports).size).toBe(ports.length);
    const names = files.map((s) => /^name: (.+)$/m.exec(s)?.[1]);
    expect(new Set(names).size).toBe(files.length);
    expect(paidLedgerFile("/a")).not.toBe(paidLedgerFile("/b"));
    expect(paidLedgerFile()).toBe(path.join(process.cwd(), "data", "local", "paid-tests", "ledger.jsonl"));
  });
  it("runs without a key, so no test can cost money", () => expect(process.env.OPENAI_API_KEY).toBe(""));
});
