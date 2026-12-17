import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openPaidRun } from "@/cost/budget";

/** The repository's testing policy (AGENTS.md, Testing). Blocked connections are tried in processes of their own, with addresses that exist nowhere: if the guard has a gap, nobody is contacted. */
const GUARD = new URL("../scripts/testing/no-paid-providers.mjs", import.meta.url).href;
const scripts = (JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> }).scripts;
const attempt = (code: string, env: Record<string, string> = {}) => new Promise<{ out: string; log: string }>((done) => {
  const log = path.join(mkdtempSync(path.join(tmpdir(), "guard-")), "log");
  execFile(process.execPath, [`--import=${GUARD}`, "--input-type=module", "-e", code], { env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", PAID_GUARD_LOG: log, ...env }, timeout: 20_000 }, (_, out) => done({ out: out.trim(), log: existsSync(log) ? readFileSync(log, "utf8").trim() : "" }));
});
/** A name that cannot be found is an error too, so the message must be the guard's. */
const caught = (call: string) => `try { await (${call}); console.log("CONNECTED"); } catch (e) { let all = ""; for (let x = e; x; x = x.cause) all += x.message; console.log("refused", all.includes("Free tests may only connect")); }`;

describe("free tests cannot reach a provider", () => {
  it.each([
    ["fetch", `fetch("https://provider.invalid/v1/models")`, "provider.invalid"],
    ...["https", "http"].flatMap((m) => [["", ""], [" with an agent", ", { agent: new h.default.Agent({ keepAlive: true }) }"]].map(([name, o]) => [`${m}${name}`, `import("node:${m}").then((h) => new Promise((ok, no) => h.default.get("${m}://provider.invalid"${o}, ok).on("error", no)))`, "provider.invalid"] as [string, string, string])),
    ["tls", `import("node:tls").then((t) => new Promise((ok, no) => t.default.connect(443, "provider.invalid", ok).on("error", no)))`, "provider.invalid"],
    ["http2", `import("node:http2").then((h) => new Promise((ok, no) => h.default.connect("https://provider.invalid", ok).on("error", no)))`, "provider.invalid"],
    ["the OpenAI library", `import("openai").then(({ default: O }) => new O({ apiKey: "invented", baseURL: "https://provider.invalid/v1", maxRetries: 0 }).models.list())`, "provider.invalid"],
    ["a WebSocket", `import("ws").then(({ default: W }) => new Promise((ok, no) => { const w = new W("wss://provider.invalid/v1/realtime"); w.on("open", ok); w.on("error", no); }))`, "provider.invalid"],
    ["an address without a name", `import("node:net").then((n) => new Promise((ok, no) => n.default.connect(443, "192.0.2.1", ok).on("error", no)))`, "192.0.2.1"],
    ["a provider nobody listed", `fetch("https://llm.invalid")`, "llm.invalid"],
  ])("%s", async (_, call, host) => {
    const r = await attempt(caught(call));
    expect(r.out).toBe("refused true");
    expect(r.log).toBe(host);
  });
  it("this computer stays reachable", async () => {
    const server = http.createServer((_, res) => res.end("hello")).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const { port } = server.address() as { port: number };
    for (const host of ["127.0.0.1", "localhost"]) expect((await attempt(`console.log(await (await fetch("http://${host}:${port}")).text())`)).out).toMatch(/hello/);
    server.close();
  });
  it("keys from the shell are empty", async () => {
    expect((await attempt("console.log(JSON.stringify([process.env.OPENAI_API_KEY, process.env.OTHER_API_KEY]))", { OPENAI_API_KEY: "sk-invented", OTHER_API_KEY: "invented" })).out).toBe('["",""]');
  });
  it("the run fails even if the code caught the error and ended well", () => {
    const free = JSON.stringify(new URL("../scripts/testing/free.mjs", import.meta.url).href);
    const run = (code: string) => spawnSync(process.execPath, ["--input-type=module", "-e", `const { runGuarded } = await import(${free}); console.log("ok:", runGuarded([[process.execPath, "--input-type=module", "-e", ${JSON.stringify(code)}]]));`], { encoding: "utf8" });
    const bad = run(`await fetch("https://provider.invalid").catch(() => undefined);`);
    expect(bad.stdout).toContain("ok: false");
    expect(bad.stderr).toContain("provider.invalid");
    expect(run("process.exit(0)").stdout).toContain("ok: true");
    expect(run("process.exit(1)").stdout).toContain("ok: false");
  });
  it("is active in this very process, however Vitest was started", async () => {
    for (const f of ["vitest.config.ts", "vitest.integration.config.ts"]) expect(readFileSync(f, "utf8"), f).toContain('setupFiles: ["tests/no-paid-api.ts"]');
    expect((globalThis as Record<symbol, unknown>)[Symbol.for("medicaid-voice-navigator.no-paid-providers")]).toBe(true);
  });
});

describe("commands", () => {
  it("has the standard ones, all free ones behind the guard", () => {
    expect(scripts["test:paid"]).toBe("node scripts/testing/paid.mjs run");
    for (const n of ["test", "test:unit", "test:integration", "test:e2e", "test:all", "test:walkthrough"]) expect(scripts[n], n).toMatch(/^node scripts\/testing\/free\.mjs (unit|integration|e2e|all|walkthrough)$/);
  });
  it("no other command contains or starts a live test", () => {
    const live = /--paid|testing\/paid|voice-eval|voice-smoke|name-eval|generate-clips|scripts\/eval|run (test:paid|eval:)/;
    for (const [n, c] of Object.entries(scripts)) if (!["test:paid", "test:paid:plan", "eval:voice-application"].includes(n)) expect(c, n).not.toMatch(live);
    expect(readFileSync("scripts/testing/free.mjs", "utf8")).not.toMatch(/voice-eval|voice-smoke|name-eval|generate-clips|scripts\/eval/);
  });
  it("the free ones refuse --paid, the live one refuses everything but one named test with both flags", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, args, { encoding: "utf8", env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", OPENAI_API_KEY: "sk-invented" } });
    expect(run("scripts/testing/free.mjs", "unit", "--paid").status).toBe(2);
    for (const args of [[], ["voice-application"], ["voice-application", "--paid"], ["voice-application", "--max-usd=1"], ["voice-application", "--paid", "--max-usd=0"], ["--paid", "--max-usd=1"], ["all", "--paid", "--max-usd=1"]]) {
      const r = run("scripts/testing/paid.mjs", "run", ...args);
      expect(r.status, args.join(" ")).toBe(2);
      expect(r.stderr, args.join(" ")).toContain("Nothing was started");
    }
    expect(run("scripts/testing/paid.mjs", "plan", "voice-application", "--paid", "--max-usd=1").status).toBe(2);
  });
  it("the plan shows every live test and starts none", () => {
    const r = spawnSync(process.execPath, ["scripts/testing/paid.mjs", "plan"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" } });
    expect(r.status).toBe(0);
    expect(r.stdout.match(/Nothing was started\.$/gm)).toHaveLength(8);
    expect(r.stdout).toContain("Estimated API spend: $0");
  }, 60_000);
});

describe("CI", () => {
  const ask = (env: Record<string, string>) => {
    let left: number | null = null;
    try { openPaidRun({ script: "x", scenarios: [], argv: ["--paid", "--max-usd=1"], env, file: path.join(tmpdir(), "unused"), say: () => undefined, exit: (c) => { left = c; throw new Error("exit"); } }); } catch { /* left */ }
    return left;
  };
  it("never runs a live test unless a person started the workflow", () => {
    expect([ask({ CI: "true", GITHUB_EVENT_NAME: "push" }), ask({ CI: "true", GITHUB_EVENT_NAME: "pull_request" }), ask({ CI: "true" }), ask({ CI: "true", GITHUB_EVENT_NAME: "schedule" })]).toEqual([2, 2, 2, 2]);
    expect(ask({ CI: "true", GITHUB_EVENT_NAME: "workflow_dispatch" })).toBeNull();
  });
  /** A workflow with live tests or a provider key may only have the manual trigger. */
  const allowed = (yaml: string) => !/test:paid(?!:plan)|eval:voice|--paid|_API_KEY|scripts\/eval|voice-eval|voice-smoke|name-eval|generate-clips/.test(yaml) || (/workflow_dispatch/.test(yaml) && !/\b(push|pull_request|pull_request_target|schedule|workflow_run|workflow_call|repository_dispatch|merge_group)\s*[:,\]]/.test(yaml));
  it("every workflow in the repository follows that", () => {
    const dir = ".github/workflows";
    for (const f of existsSync(dir) ? readdirSync(dir) : []) expect(allowed(readFileSync(path.join(dir, f), "utf8")), f).toBe(true);
    expect(allowed("on: [push]\njobs: npm run test:all")).toBe(true);
    expect(allowed("on: [push, workflow_dispatch]\nrun: npm run test:paid -- x")).toBe(false);
    expect(allowed("on:\n  pull_request:\nenv: OPENAI_API_KEY")).toBe(false);
    expect(allowed("on:\n  workflow_dispatch:\nrun: npm run test:paid -- x")).toBe(true);
  });
});
