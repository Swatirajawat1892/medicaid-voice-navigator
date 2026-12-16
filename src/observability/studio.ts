import type { AnySpan } from "@mastra/core/observability";
import { log } from "./harness-instrumentation";
import { LogLimiter } from "./logging";
import { activeSignals, inScope, Operation, quietly, type Scope, watch } from "./tracing";

const limiter = new LogLimiter();
const attempts = new Map<string, number>();

/** A tool call of a Mastra text agent: Mastra traces the call itself; what the harness and the database do is added below it. */
export function inStudioTool<T extends Record<string, unknown>>(span: AnySpan | undefined, tool: string, work: () => Promise<T>): Promise<T> {
  const signals = activeSignals();
  if (!signals) return work();
  const scope: Scope = { signals, at: span?.isValid ? new Operation(span, signals) : null, channel: "studio", limiter, attempts, contextReason: "continuation" };
  const started = performance.now();
  const result = inScope(scope, work);
  watch(result, (r) => quietly(signals, () => {
    const { ok, code } = r as { ok?: unknown; code?: string };
    const status = ok === false ? "refused" : "executed", durationMs = Math.round(performance.now() - started);
    signals.metric("tool_call", 1, { tool, status, code }, scope.at);
    signals.metric("tool_ms", durationMs, { tool, status }, scope.at);
    log(scope, ok === false ? "warn" : "info", ok === false ? "tool.refused" : "tool.executed", { tool, status, code, durationMs });
  }), () => undefined);
  return result;
}
