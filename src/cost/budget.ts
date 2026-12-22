import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * The gate in front of every script that can spend money at the provider.
 * Nothing starts without `--paid` and `--max-usd`. No relative imports and
 * only erasable types, so plain Node can load it from the .mjs scripts.
 *
 * These are limits on what OUR scripts start, based on estimates. They are not
 * a billing cap: a running call goes on until it ends, estimates can be wrong,
 * other checkouts and computers keep estimates of their own, and other programs
 * may use the same key. A real cap belongs in the provider's project settings.
 */
export interface PaidLimits {
  maxUsd: number;
  maxUsdPerDay: number;
  maxCalls: number;
  maxMinutes: number;
  /** Repeating something that failed. 0: never. */
  maxRetries: number;
  /** Deliberately high, so that estimates err on the safe side. The human call of 2026-12-17 was about $0.17 a minute. */
  usdPerMinute: number;
}
export interface PaidScenario {
  id: string;
  title: string;
  calls: number;
  /** All its calls together. */
  minutes: number;
  /** For a model with other prices. Otherwise the limit for the most expensive one. */
  usdPerMinute?: number;
}
export const PAID_DEFAULTS: PaidLimits = { maxUsd: 0, maxUsdPerDay: 5, maxCalls: 10, maxMinutes: 30, maxRetries: 0, usdPerMinute: 0.3 };
/** gpt-4o-mini-tts: about 1,000 characters a minute at about 1.5 cents, doubled. */
const TTS_USD_PER_CHARACTER = 0.00003;

export class PaidLimitError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PaidLimitError";
    this.code = code;
  }
}

/** One line per reservation and per result. Amounts, times and script names only. */
export interface LedgerLine {
  id: string;
  at: string;
  script: string;
  component: "assistant_and_transcription" | "synthetic_caller" | "evaluation";
  /** "unconfirmed": nobody could tell whether the call is over. `usd` is then at least what was reserved. */
  state: "reserved" | "done" | "unconfirmed";
  usd: number;
}
/** A call that never reported back, or whose end was not confirmed, keeps its full reservation. */
export function spent(lines: readonly LedgerLine[], since: Date): number {
  const last = new Map<string, LedgerLine>();
  for (const l of lines) if (Date.parse(l.at) >= since.getTime() && last.get(l.id)?.state !== "done") last.set(l.id, l);
  return [...last.values()].reduce((n, l) => n + l.usd, 0);
}
export function readLedger(file: string): LedgerLine[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as LedgerLine]; } catch { return []; } });
}

/** For decisions about money: a line that cannot be read could be a reservation, so it is an error and not skipped. */
function checkedLedger(file: string): LedgerLine[] {
  const lines = readLedger(file), raw = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
  if (raw > lines.length || lines.some((l) => !Number.isFinite(l.usd) || l.usd < 0 || Number.isNaN(Date.parse(l.at)))) throw new PaidLimitError("LEDGER_DAMAGED", `${file} has lines that cannot be read, so the money already used is unknown. Nothing is started.`);
  return lines;
}
/**
 * One process at a time checks the budget and reserves from it. Otherwise two
 * scripts could both see the same free amount. If the lock stays, nothing is
 * started: guessing that it is stale could let both in.
 */
function exclusively<T>(file: string, waitMs: number, work: () => T): T {
  const lock = `${file}.lock`, until = Date.now() + waitMs;
  mkdirSync(path.dirname(file), { recursive: true });
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
      if (Date.now() >= until) throw new PaidLimitError("LEDGER_BUSY", `${lock} is held by another paid script. If none is running, delete it. Nothing is started.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    return work();
  } finally {
    unlinkSync(lock);
  }
}

const flag = (argv: readonly string[], name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
function amount(name: string, v: string | undefined, fallback: number, max: number): number {
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max) throw new PaidLimitError("INVALID_LIMIT", `${name} must be a number from 0 to ${max}.`);
  return n;
}
/** Command line first, then environment, then the defaults. `--max-usd` has no other source: it is the approval. */
export function limitsFrom(argv: readonly string[], env: Record<string, string | undefined>): PaidLimits {
  return {
    maxUsd: amount("--max-usd", flag(argv, "max-usd"), PAID_DEFAULTS.maxUsd, 100),
    maxUsdPerDay: amount("PAID_TESTS_MAX_USD_PER_DAY", env.PAID_TESTS_MAX_USD_PER_DAY, PAID_DEFAULTS.maxUsdPerDay, 1000),
    maxCalls: amount("--max-calls", flag(argv, "max-calls") ?? env.PAID_TESTS_MAX_CALLS, PAID_DEFAULTS.maxCalls, 1000),
    maxMinutes: amount("--max-minutes", flag(argv, "max-minutes") ?? env.PAID_TESTS_MAX_MINUTES, PAID_DEFAULTS.maxMinutes, 600),
    maxRetries: amount("--max-retries", flag(argv, "max-retries") ?? env.PAID_TESTS_MAX_RETRIES, PAID_DEFAULTS.maxRetries, 5),
    usdPerMinute: amount("PAID_TESTS_USD_PER_MINUTE", env.PAID_TESTS_USD_PER_MINUTE, PAID_DEFAULTS.usdPerMinute, 10) || PAID_DEFAULTS.usdPerMinute,
  };
}
export const estimateOf = (scenarios: readonly PaidScenario[], limits: PaidLimits) => scenarios.reduce((n, s) => n + s.minutes * (s.usdPerMinute ?? limits.usdPerMinute), 0);

/** Counts calls, minutes, retries and estimated dollars, and refuses to start anything beyond a limit. */
export class PaidRun {
  readonly limits: PaidLimits;
  private readonly script: string;
  private readonly file: string;
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly open = new Map<string, { at: number; reserved: number; rate: number; component: LedgerLine["component"] }>();
  private readonly mine = new Set<string>();
  private unconfirmed = 0;
  private calls = 0;
  private retries = 0;
  private readonly lockWaitMs: number;

  constructor(o: { script: string; limits: PaidLimits; file: string; now?: () => number; lockWaitMs?: number }) {
    this.lockWaitMs = o.lockWaitMs ?? 5_000;
    this.script = o.script;
    this.limits = o.limits;
    this.file = o.file;
    this.now = o.now ?? Date.now;
    this.startedAt = this.now();
  }
  private write(l: Omit<LedgerLine, "at" | "script">) {
    mkdirSync(path.dirname(this.file), { recursive: true });
    appendFileSync(this.file, `${JSON.stringify({ ...l, at: new Date(this.now()).toISOString(), script: this.script })}\n`);
  }
  /** A running call that takes longer than was reserved for it. */
  private get overrun(): number {
    return [...this.open.values()].reduce((n, c) => n + Math.max(0, ((this.now() - c.at) / 60_000) * c.rate - c.reserved), 0);
  }
  /** Estimated dollars of this run so far, with what is reserved for running calls. */
  get usd(): number {
    return spent(readLedger(this.file).filter((l) => this.mine.has(l.id)), new Date(0)) + this.overrun;
  }
  /** Only inside `exclusively`. */
  private assertRoom(next: number) {
    const { limits } = this, all = checkedLedger(this.file);
    if (this.usd + next > limits.maxUsd) throw new PaidLimitError("BUDGET_REACHED", `Budget reached: about $${this.usd.toFixed(2)} used or reserved, $${next.toFixed(2)} more needed, $${limits.maxUsd.toFixed(2)} allowed. Nothing new is started.`);
    // Other scripts and earlier runs of the last 24 hours count too.
    const day = spent(all, new Date(this.now() - 24 * 3_600_000)) + this.overrun;
    if (day + next > limits.maxUsdPerDay) throw new PaidLimitError("DAILY_BUDGET_REACHED", `Daily budget reached: about $${day.toFixed(2)} in 24 hours, $${limits.maxUsdPerDay.toFixed(2)} allowed.`);
    if ((this.now() - this.startedAt) / 60_000 >= limits.maxMinutes) throw new PaidLimitError("TIME_LIMIT", `Time limit reached: ${limits.maxMinutes} minutes.`);
  }
  /** Before every paid call. Reserves its expected cost; throws instead of going over a limit. */
  begin(minutes: number, o: { retry?: boolean; component?: LedgerLine["component"]; usdPerMinute?: number } = {}): string {
    // It may still be running and costing money, so nothing is started next to it.
    if (this.unconfirmed > 0) throw new PaidLimitError("CALL_NOT_ENDED", "The end of an earlier call of this run was not confirmed. Nothing new is started.");
    if (o.retry && this.retries >= this.limits.maxRetries) throw new PaidLimitError("RETRY_LIMIT", `No more repetitions: ${this.limits.maxRetries} allowed.`);
    if (this.calls >= this.limits.maxCalls) throw new PaidLimitError("CALL_LIMIT", `Call limit reached: ${this.limits.maxCalls}.`);
    const rate = o.usdPerMinute ?? this.limits.usdPerMinute, reserved = minutes * rate;
    if (!Number.isFinite(reserved) || reserved <= 0) throw new PaidLimitError("INVALID_LIMIT", "A paid call needs an expected length above 0 minutes.");
    const id = randomUUID(), component = o.component ?? "assistant_and_transcription";
    exclusively(this.file, this.lockWaitMs, () => {
      this.assertRoom(reserved);
      this.write({ id, component, state: "reserved", usd: reserved });
    });
    this.calls++;
    if (o.retry) this.retries++;
    this.mine.add(id);
    this.open.set(id, { at: this.now(), reserved, rate, component });
    return id;
  }
  /**
   * Only after its end is CONFIRMED: gives back what was reserved and not used. Not known? Then `keep`.
   * `usd`: the estimate from its reported usage, if there is one; otherwise its length counts.
   */
  end(id: string | null | undefined, usd?: number | null): void {
    const c = id ? this.open.get(id) : undefined;
    if (!id || !c) return;
    this.open.delete(id);
    this.write({ id, component: c.component, state: "done", usd: usd ?? ((this.now() - c.at) / 60_000) * c.rate });
  }
  /** Its end could not be confirmed: the reservation stays, or its length if that is more, and this run starts nothing else. */
  keep(id: string | null | undefined): void {
    const c = id ? this.open.get(id) : undefined;
    if (!id || !c) return;
    this.open.delete(id);
    this.unconfirmed++;
    this.write({ id, component: c.component, state: "unconfirmed", usd: Math.max(c.reserved, ((this.now() - c.at) / 60_000) * c.rate) });
  }
  settle(id: string | null | undefined, ended: boolean): void {
    if (ended) this.end(id);
    else this.keep(id);
  }
  /** When the process ends. Leaving is no proof that a call is over. */
  keepOpenCalls(): void {
    for (const id of [...this.open.keys()]) this.keep(id);
  }
  /** Before speech is synthesized for the caller. Cached clips cost nothing and need no call. */
  tts(text: string): void {
    const usd = text.length * TTS_USD_PER_CHARACTER, id = randomUUID();
    exclusively(this.file, this.lockWaitMs, () => {
      this.assertRoom(usd);
      this.write({ id, component: "synthetic_caller", state: "done", usd });
    });
    this.mine.add(id);
  }
  summary(): string {
    return `paid run: ${this.calls} calls, ${this.retries} repetitions, about $${this.usd.toFixed(2)} (estimate, of $${this.limits.maxUsd.toFixed(2)} allowed), ${((this.now() - this.startedAt) / 60_000).toFixed(1)} minutes${this.unconfirmed ? `; ${this.unconfirmed} calls whose end was NOT confirmed: their full reservation stays counted` : ""}`;
  }
}

/** The text to show the person who has to approve the cost. */
export function proposal(script: string, scenarios: readonly PaidScenario[], limits: PaidLimits): string {
  const max = estimateOf(scenarios, limits), calls = scenarios.reduce((n, s) => n + s.calls, 0), minutes = Math.ceil(scenarios.reduce((n, s) => n + s.minutes, 0));
  // Without these the run would stop halfway at a default limit.
  const more = `${calls > limits.maxCalls ? ` --max-calls=${calls}` : ""}${minutes >= limits.maxMinutes ? ` --max-minutes=${minutes + 5}` : ""}`;
  return [
    `PAID TEST: ${script} uses the real OpenAI API and costs money. Nothing was started.`,
    ...scenarios.map((s) => `  ${s.id.padEnd(10)} ${s.title}: ${s.calls} call${s.calls === 1 ? "" : "s"}, about ${s.minutes} min, up to $${(s.minutes * (s.usdPerMinute ?? limits.usdPerMinute)).toFixed(2)}`),
    `  Estimated maximum: $${max.toFixed(2)} at ${[...new Set(scenarios.map((s) => `$${(s.usdPerMinute ?? limits.usdPerMinute).toFixed(2)}`))].join(" and ")} a minute. An estimate, not a billing limit.`,
    `  To run it after approval: add --paid --max-usd=${Math.max(0.1, Math.ceil(max * 10) / 10).toFixed(2)}${more}`,
    ...(max > limits.maxUsdPerDay ? [`  More than the daily limit of $${limits.maxUsdPerDay.toFixed(2)} (PAID_TESTS_MAX_USD_PER_DAY): it would stop there.`] : []),
    `  Also: --max-calls (${limits.maxCalls}) --max-minutes (${limits.maxMinutes}) --max-retries (${limits.maxRetries})`,
  ].join("\n");
}

/** Where all scripts of this folder keep their estimates. data/local is ignored by Git. */
export const paidLedgerFile = (root = process.cwd()) => path.join(root, "data", "local", "paid-tests", "ledger.jsonl");

/**
 * First line of every paid script. Without the explicit approval flags it
 * prints what would run and what it could cost, and ends the process (code 2).
 */
export function openPaidRun(o: { script: string; scenarios: readonly PaidScenario[]; argv?: readonly string[]; env?: Record<string, string | undefined>; exit?: (code: number) => never; say?: (text: string) => void; file?: string }): PaidRun {
  const argv = o.argv ?? process.argv, say = o.say ?? console.log, exit = o.exit ?? ((c: number) => process.exit(c));
  let limits: PaidLimits;
  try {
    limits = limitsFrom(argv, o.env ?? process.env);
  } catch (e) {
    say((e as Error).message);
    return exit(2);
  }
  const env = o.env ?? process.env;
  if (env.CI && env.GITHUB_EVENT_NAME !== "workflow_dispatch") {
    say(`PAID TEST: ${o.script} never runs automatically. In CI it needs a workflow that a person started by hand.`);
    return exit(2);
  }
  if (!argv.includes("--paid") || limits.maxUsd <= 0) {
    say(proposal(o.script, o.scenarios, limits));
    return exit(2);
  }
  const run = new PaidRun({ script: o.script, limits, file: o.file ?? paidLedgerFile() });
  say(`PAID: ${o.script}, at most about $${limits.maxUsd.toFixed(2)}, ${limits.maxCalls} calls, ${limits.maxMinutes} minutes.`);
  if (!o.exit) {
    // A hanging script must not keep a paid connection open.
    setTimeout(() => { say(`Time limit of ${limits.maxMinutes} minutes reached. Stopping.`); process.exit(3); }, limits.maxMinutes * 60_000).unref();
    process.on("exit", () => { run.keepOpenCalls(); say(run.summary()); });
  }
  return run;
}
