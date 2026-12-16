import { AsyncLocalStorage } from "node:async_hooks";
import { type AnySpan, EntityType, type ObservabilityInstance, SpanType } from "@mastra/core/observability";
import { type Labels, type MetricName } from "./metrics";
import { clean, type SpanName } from "./sanitization";
import { LogLimiter } from "./logging";

export type Data = Record<string, string | number | boolean | undefined | null>;
export type Level = "debug" | "info" | "warn" | "error";
export interface EndOptions {
  /** A listed word; "error" marks the span as failed. */
  outcome?: string;
  reason?: string | undefined;
  data?: Data;
  attributes?: Record<string, unknown>;
  /** When it really ended, if that was before now. */
  at?: Date;
}
export interface StartOptions {
  type?: SpanType;
  entity?: { type: EntityType; id: string; name: string };
  attributes?: Record<string, unknown>;
  /** When it really started, if that was before now. */
  startTime?: Date;
}

const entityOf = (e: StartOptions["entity"]) => (e ? { entityType: e.type, entityId: e.id, entityName: e.name } : {});

/** One running operation: a thin layer over a Mastra span. Ending it twice is harmless. */
export class Operation {
  ended = false;
  constructor(readonly span: AnySpan, private readonly signals: Signals) {}

  child(name: SpanName, data: Data = {}, o: StartOptions = {}): Operation {
    return new Operation(this.span.createChildSpan({ name, type: o.type ?? SpanType.GENERIC, metadata: this.signals.checked(data), ...entityOf(o.entity), ...(o.attributes ? { attributes: o.attributes } : {}), ...(o.startTime ? { startTime: o.startTime } : {}) } as never) as AnySpan, this.signals);
  }
  /** Something that happened at one moment: no duration is claimed. */
  moment(name: SpanName, data: Data = {}): void {
    this.span.createEventSpan({ name, type: SpanType.GENERIC, metadata: this.signals.checked(data) } as never);
  }
  set(data: Data): void {
    if (!this.ended) this.span.update({ metadata: this.signals.checked(data) } as never);
  }
  end(o: EndOptions = {}): void {
    if (this.ended) return;
    this.ended = true;
    const outcome = o.outcome ?? "success";
    if (outcome === "error") this.span.error({ error: new Error(o.reason ?? "error"), endSpan: false } as never);
    // `endTime` is honored by @mastra/observability 1.25.1 but missing in its types. A test checks it.
    this.span.end({ outcome, ...(o.reason ? { stopReason: o.reason } : {}), metadata: this.signals.checked(o.data ?? {}), ...(o.attributes ? { attributes: o.attributes } : {}), ...(o.at ? { endTime: o.at } : {}) } as never);
  }
}

/** Creates spans, metrics and logs on one Mastra observability instance. */
export class Signals {
  /** Metadata entries that were not allowed, and errors inside the instrumentation. */
  readonly problems = { metadata: 0, errors: 0 };
  constructor(private readonly instance: ObservabilityInstance) {}

  checked(data: Data): Record<string, string | number | boolean> {
    const c = clean(data);
    this.problems.metadata += c.rejected;
    return c.data;
  }
  root(name: SpanName, data: Data, o: StartOptions & { links?: { traceId: string; spanId: string }[] } = {}): Operation {
    return new Operation(this.instance.startSpan({ name, type: o.type ?? SpanType.GENERIC, metadata: this.checked(data), tags: ["synthetic"], ...entityOf(o.entity), ...(o.links ? { links: o.links } : {}), ...(o.attributes ? { attributes: o.attributes } : {}), ...(o.startTime ? { startTime: o.startTime } : {}) } as never) as AnySpan, this);
  }
  metric(name: MetricName, value: number, labels: Labels = {}, at?: Operation | null): void {
    const given = Object.fromEntries(Object.entries(labels).filter((e): e is [string, string] => e[1] !== undefined));
    this.instance.getMetricsContext?.(at?.span).emit(name, value, given);
  }
  log(level: Level, event: string, data: Data, at?: Operation | null): void {
    this.instance.getLoggerContext?.(at?.span)[level](event, this.checked({ ...data, event }));
  }
}

/** Where in a trace the current code runs. Set explicitly around each operation, because Realtime events arrive outside of any request. */
export interface Scope {
  signals: Signals;
  at: Operation | null;
  channel: "voice" | "studio";
  limiter: LogLimiter;
  /** Why the reply being prepared was needed. */
  contextReason?: string;
  /** Shared by all scopes of one conversation. */
  memory: { planned: string | null };
}
const scopes = new AsyncLocalStorage<Scope>();
export const currentScope = () => scopes.getStore();
export const inScope = <T>(scope: Scope, work: () => T): T => scopes.run(scope, work);

let active: Signals | null = null;
/** The process-wide instance, for work that belongs to no session. Null: off. */
export const setActiveSignals = (s: Signals | null) => { active = s; };
export const activeSignals = () => active;

/** Runs instrumentation. Whatever goes wrong in it stays in it. */
export function quietly(signals: Signals | null | undefined, work: () => void): void {
  try {
    work();
  } catch {
    if (signals) signals.problems.errors++;
  }
}

/** Watches a promise without delaying it or changing its result. */
export function watch(result: unknown, done: (value: unknown) => void, failed: (error: unknown) => void): void {
  if (result instanceof Promise) result.then(done, failed);
  else done(result);
}

/**
 * The same object, with some methods replaced. The others run on the original,
 * so its private state stays in one place, and methods added later are passed on.
 */
export function intercept<T extends object>(target: T, replaced: Partial<Record<string, (...args: never[]) => unknown>>): T {
  return new Proxy(target, {
    get(t, key) {
      if (typeof key === "string" && Object.hasOwn(replaced, key) && typeof Reflect.get(t, key) === "function") return replaced[key];
      const v: unknown = Reflect.get(t, key);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
}
