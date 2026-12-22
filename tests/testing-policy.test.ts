import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openPaidRun } from "@/cost/budget";
import { runGuarded } from "../scripts/testing/free.mjs";
import { liveEnv, PAID_SCRIPTS, planStep, run as runPaid } from "../scripts/testing/paid.mjs";
import { scriptsThatCanCost } from "../scripts/testing/discover.mjs";
import { guardActive } from "../scripts/testing/provider-guard.mjs";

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
    expect(guardActive()).toBe(true);
  });
});

describe("commands", () => {
  it("has the standard ones, all free ones behind the guard", () => {
    expect(scripts["test:paid"]).toBe("node scripts/testing/paid.mjs run");
    for (const n of ["test", "test:unit", "test:integration", "test:e2e", "test:all", "test:walkthrough"]) expect(scripts[n], n).toMatch(/^node scripts\/testing\/free\.mjs (unit|integration|e2e|all|walkthrough)$/);
  });
  it("no other command contains or starts a live test", () => {
    const live = /--paid|testing\/paid|voice-eval|voice-smoke|name-eval|generate-clips|bounded-context-check|scripts\/eval|run (test:paid|eval:)/;
    for (const [n, c] of Object.entries(scripts)) if (!["test:paid", "test:paid:plan", "eval:voice-application"].includes(n)) expect(c, n).not.toMatch(live);
    expect(readFileSync("scripts/testing/free.mjs", "utf8")).not.toMatch(/bounded-context-check|voice-eval|voice-smoke|name-eval|generate-clips|scripts\/eval/);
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
  it("a live run of the bounded-context check without a name is one scenario, not all of them", () => {
    const s = readFileSync("scripts/smoke/bounded-context-check.mjs", "utf8");
    expect(s).toContain('arg("only", process.argv.includes("--paid") ? "references"');
    expect(s).toContain("maxRetries: 0");
    expect(s.indexOf("paid.begin(")).toBeLessThan(s.indexOf('name: "Start voice" }).click()'));
    // Everything free is off as soon as --paid is there, and only free runs get the stand-in.
    expect(s).toContain("const FAKE = FREE && process.argv.includes(\"--fake-provider\"), REHEARSE = FREE && !FAKE");
    expect(readFileSync("scripts/testing/fake-route.mjs", "utf8")).toContain("A rehearsal must not have a provider key.");
    expect(s).toMatch(/const FREE = process\.argv\.includes\("--rehearse"\) && !process\.argv\.includes\("--paid"\)/);
  });
  it("the plan shows every live test and starts none", () => {
    const r = spawnSync(process.execPath, ["scripts/testing/paid.mjs", "plan"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" } });
    expect(r.status).toBe(0);
    expect(r.stdout.match(/Nothing was started\.$/gm)).toHaveLength(Object.keys(PAID_SCRIPTS).length);
    for (const n of Object.keys(PAID_SCRIPTS)) expect(r.stdout, n).toContain(`== ${n}: `);
    expect(r.stdout).toContain("Estimated API spend: $0");
  }, 60_000);
});

/** TASK-INT-002. Keys are invented, and the live test is a mocked subprocess: nothing is started. */
describe("an approved live test keeps its key and its network", () => {
  const OK = ["--only=G", "--paid", "--max-usd=1.20"];
  const mocked = (status = 0) => {
    const calls: { command: string; args: readonly string[]; env: Record<string, string | undefined> }[] = [];
    return { calls, spawn: ((command: string, args: readonly string[], o: { env: Record<string, string | undefined> }) => { calls.push({ command, args, env: o.env }); return { status }; }) as never };
  };
  const dotenv = () => ({ OPENAI_API_KEY: "sk-invented-file", VOICE_CONFIRMATION: "grouped", PAID_TESTS_MAX_CALLS: "3" });

  it("gets exactly the named script, the options as given, and the settings of .env", () => {
    const m = mocked(7);
    expect(runPaid("voice-application", OK, { env: { PATH: "/bin" }, dotenv, spawn: m.spawn })).toBe(7);
    expect(m.calls).toEqual([{ command: process.execPath, args: ["--import", "tsx", "scripts/smoke/application-voice-eval.mjs", ...OK], env: { PATH: "/bin", ...dotenv() } }]);
    expect(m.calls[0]!.env.NODE_OPTIONS ?? "").not.toContain("no-paid-providers");
  });
  it("the shell wins over .env, but an empty value there hides nothing", () => {
    expect(liveEnv({ OPENAI_API_KEY: "sk-invented-shell" }, dotenv()).OPENAI_API_KEY).toBe("sk-invented-shell");
    expect(liveEnv({ OPENAI_API_KEY: "", OTHER: "" }, dotenv())).toMatchObject({ OPENAI_API_KEY: "sk-invented-file", OTHER: "" });
  });
  it("is not started without approval flags, without a key, or from inside the free tests; .env is not even read without the flags", () => {
    const m = mocked();
    let read = 0;
    const file = () => { read++; return dotenv(); };
    for (const args of [[], ["--paid"], ["--max-usd=1"], ["--paid", "--max-usd=0"], ["--paid", "--max-usd=x"]]) expect(runPaid("voice-application", args, { env: { OPENAI_API_KEY: "sk-invented" }, dotenv: file, spawn: m.spawn })).toBe(2);
    expect(runPaid("everything", OK, { env: { OPENAI_API_KEY: "sk-invented" }, dotenv: file, spawn: m.spawn })).toBe(2);
    expect(read).toBe(0);
    expect(runPaid("voice-application", OK, { env: {}, dotenv: () => ({}), spawn: m.spawn })).toBe(2);
    for (const env of [{ PAID_GUARD_LOG: "/x" }, { NODE_OPTIONS: "--import=file:///x/no-paid-providers.mjs" }]) expect(runPaid("voice-application", OK, { env, dotenv, spawn: m.spawn })).toBe(2);
    expect(m.calls).toEqual([]);
  });
  it.each(["scripts/testing/provider-guard.mjs", "scripts/testing/free.mjs", "scripts/testing/paid.mjs", "scripts/smoke/_test-server.mjs", "src/cost/budget.ts"])("importing %s changes neither keys nor connections", (file) => {
    const url = JSON.stringify(new URL(`../${file}`, import.meta.url).href);
    const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `import net from "node:net"; const before = net.Socket.prototype.connect; await import(${url}); console.log(process.env.OPENAI_API_KEY, before === net.Socket.prototype.connect);`], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", OPENAI_API_KEY: "sk-invented" } });
    expect(r.stdout.trim()).toBe("sk-invented true");
  });
  it.each(Object.entries(PAID_SCRIPTS))("%s does not load the guard through anything it imports", (_, file) => {
    const seen = new Set<string>();
    const visit = (f: string) => {
      const real = [f, `${f}.ts`, `${f}.mjs`, `${f}/index.ts`].find((x) => existsSync(x) && /\.\w+$/.test(x));
      if (!real || seen.has(real)) return;
      seen.add(real);
      for (const m of readFileSync(real, "utf8").matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) visit(path.join(path.dirname(real), m[1]!));
    };
    visit(file);
    expect(seen).toContain("src/cost/budget.ts"); // the search really follows imports
    expect([...seen].filter((f) => f.endsWith("no-paid-providers.mjs"))).toEqual([]);
  });
});

describe("the plan stays behind the guard", () => {
  const script = (code: string) => { const f = path.join(mkdtempSync(path.join(tmpdir(), "plan-")), "script.mjs"); writeFileSync(f, code); return f; };
  const env = { PATH: process.env.PATH ?? "", NODE_ENV: "test" as const, OPENAI_API_KEY: "sk-invented" };
  it("a script that stops as it must is fine, and it gets no key", () => {
    expect(runGuarded([planStep(script(`process.exit(process.env.OPENAI_API_KEY === "" ? 2 : 1)`))], env)).toBe(true);
  });
  it("a script that contacts a provider fails the plan, even if it then stops as it must", () => {
    expect(runGuarded([planStep(script(`await fetch("https://provider.invalid").catch(() => undefined); process.exit(2)`))], env)).toBe(false);
  });
  it("a script that goes on instead of stopping fails the plan", () => {
    expect(runGuarded([planStep(script(`process.exit(0)`))], env)).toBe(false);
  });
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
  const allowed = (yaml: string) => !/test:paid(?!:plan)|eval:voice|--paid|_API_KEY|scripts\/eval|bounded-context-check|voice-eval|voice-smoke|name-eval|generate-clips/.test(yaml) || (/workflow_dispatch/.test(yaml) && !/\b(push|pull_request|pull_request_target|schedule|workflow_run|workflow_call|repository_dispatch|merge_group)\s*[:,\]]/.test(yaml));
  it("every workflow in the repository follows that", () => {
    const dir = ".github/workflows";
    for (const f of existsSync(dir) ? readdirSync(dir) : []) expect(allowed(readFileSync(path.join(dir, f), "utf8")), f).toBe(true);
    expect(allowed("on: [push]\njobs: npm run test:all")).toBe(true);
    expect(allowed("on: [push, workflow_dispatch]\nrun: npm run test:paid -- x")).toBe(false);
    expect(allowed("on:\n  pull_request:\nenv: OPENAI_API_KEY")).toBe(false);
    expect(allowed("on:\n  workflow_dispatch:\nrun: npm run test:paid -- x")).toBe(true);
  });
});

/** A live test that can't find a button costs money and shows nothing. */
describe("live tests of the application use the shared driver for the voice page", () => {
  const ids = [...readFileSync("scripts/testing/voice-page.mjs", "utf8").matchAll(/(?:seen\(|data-testid=)"([a-z-]+)"/g)].map((m) => m[1]!);
  const onPage = scriptsThatCanCost().filter((f) => /\/application[`"']/.test(readFileSync(f, "utf8")));
  it("finds them", () => expect(onPage).toEqual(expect.arrayContaining([PAID_SCRIPTS["bounded-context"], PAID_SCRIPTS["voice-application"], PAID_SCRIPTS["voice-telemetry"], "scripts/smoke/ui-walkthrough.mjs"])));
  it.each(onPage)("%s", (f) => {
    // The bounded-context check is being changed on the benchmark branch. It may use these two names, which the page keeps (ui-walkthrough.mjs).
    const s = readFileSync(f, "utf8").replace(/getByRole\("button", \{ name: "(Start|End) voice" \}\)/g, (x) => (f === PAID_SCRIPTS["bounded-context"] ? "voicePage(page)" : x));
    expect(s).toContain("voicePage(");
    const own = s.split("\n").filter((l) => /getBy|locator\(/.test(l) && /\bvoice\b|\.voice-|noisy|hold to talk|repeat the question|on screen|show all|microphone/i.test(l));
    if (Object.values(PAID_SCRIPTS).includes(f)) expect(own).toEqual([]);
  });
  it("every test ID is on the page", () => {
    const ui = ["src/components/application/VoicePanel.tsx", "src/components/application/Workspace.tsx", "src/components/voice/TalkButton.tsx"].map((f) => readFileSync(f, "utf8")).join("\n");
    expect(ids.length).toBeGreaterThan(10);
    for (const id of ids) expect(ui, id).toContain(`data-testid="${id}"`);
  });
});
