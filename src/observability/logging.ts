import { PinoLogger } from "@mastra/loggers";
import type { LogLevel } from "@mastra/core/logger";
import { frameworkFacts } from "./sanitization";

/**
 * Mastra's logger, for the terminal and (through Mastra) for Studio. The
 * framework writes free text that can quote tool arguments and provider
 * answers, so only the level and fixed error facts are written. Use
 * OBSERVABILITY=off to see the framework's original messages while debugging
 * with fictional data.
 */
export class SafeLogger extends PinoLogger {
  constructor(level: LogLevel) {
    super({ name: "Mastra", level });
  }
  override debug(): void {
    // Without their text, routine messages say nothing.
  }
  override info(): void {
    // The same.
  }
  override warn(_message: string, args?: Record<string, unknown>): void {
    super.warn("mastra.framework", frameworkFacts(args));
  }
  override error(_message: string, args?: Record<string, unknown>): void {
    super.error("mastra.framework", frameworkFacts(args));
  }
  override trackException(error: Error): void {
    super.error("mastra.framework", frameworkFacts(error));
  }
  override child(): this {
    return this; // Bindings could contain anything.
  }
}

/** At most this many entries of one kind per minute and session. The rest is counted, and the number is logged once. */
const PER_MINUTE = 20;
export class LogLimiter {
  private readonly seen = new Map<string, { since: number; count: number }>();
  constructor(private readonly now: () => number = Date.now, private readonly limit = PER_MINUTE) {}

  /** `suppressed`: entries left out in the minute before. */
  allow(key: string): { ok: boolean; suppressed: number } {
    const now = this.now();
    const s = this.seen.get(key);
    if (!s || now - s.since >= 60_000) {
      if (this.seen.size > 200) this.seen.clear();
      this.seen.set(key, { since: now, count: 1 });
      return { ok: true, suppressed: s ? Math.max(0, s.count - this.limit) : 0 };
    }
    return { ok: ++s.count <= this.limit, suppressed: 0 };
  }
}
