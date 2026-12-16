import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { ApplicationRepository, ExecuteResult } from "../core/application/repository";
import { log } from "./harness-instrumentation";
import { LogLimiter } from "./logging";
import { activeSignals, currentScope, inScope, intercept, type Operation, quietly, type Scope, watch } from "./tracing";

/** Published by src/server/db/pool.ts after every transaction. */
export const TRANSACTION_CHANNEL = "navigator.db.transaction";
export interface TransactionMessage {
  /** Milliseconds. */
  waitMs: number;
  durationMs: number;
  status: "committed" | "rolled_back";
}

function onTransaction(message: unknown): void {
  const scope = currentScope();
  const signals = scope?.signals ?? activeSignals();
  quietly(signals, () => {
    const { waitMs, durationMs, status } = message as TransactionMessage;
    scope?.at?.child("postgres.transaction", { status, waitMs }, { startTime: new Date(Date.now() - durationMs) }).end();
    signals?.metric("db_transaction_ms", durationMs, { status }, scope?.at);
    signals?.metric("db_connection_wait_ms", waitMs, {}, scope?.at);
  });
}
export function watchTransactions(): () => void {
  subscribe(TRANSACTION_CHANNEL, onTransaction);
  return () => { unsubscribe(TRANSACTION_CHANNEL, onTransaction); };
}

const QUESTION_STATUS: Record<string, string> = { confirm: "confirmed", reaffirm: "confirmed", mark_not_applicable: "not_applicable" };
const codeOf = (e: unknown) => { const c = (e as { code?: unknown } | null)?.code; return typeof c === "string" ? c : "INTERNAL"; };
const outside = new LogLimiter();

/** Times the calls of a repository that belong to a conversation. Arguments and results pass through unchanged; only types, codes and revisions are recorded. */
export function observeRepository(repository: ApplicationRepository): ApplicationRepository {
  /** Runs `work` as a child of the current operation. Without observability it is just called. */
  const timed = <T>(operation: "load" | "execute" | "reconcile", start: (s: Scope) => Operation | null, work: () => Promise<T>, after?: (s: Scope, r: T, op: Operation | null) => { status: string; code?: string | undefined } | void): Promise<T> => {
    const signals = currentScope()?.signals ?? activeSignals();
    if (!signals) return work();
    const parent: Scope = currentScope() ?? { signals, at: null, channel: "voice", limiter: outside, memory: { planned: null } };
    let op: Operation | null = null;
    quietly(signals, () => { op = start(parent); });
    const started = performance.now();
    const result = inScope({ ...parent, at: op ?? parent.at }, work);
    const metric = (status: string) => signals.metric("app_operation_ms", performance.now() - started, { operation, status }, op ?? parent.at);
    watch(result, (r) => quietly(signals, () => {
      const scope = { ...parent, at: op ?? parent.at };
      const { status, code } = after?.(scope, r as T, op) ?? { status: "ok" };
      metric(status);
      op?.end({ data: { status, code } });
    }), (e) => quietly(signals, () => {
      const code = codeOf(e);
      metric("failed");
      if (operation === "execute") signals.metric("app_command", 1, { status: "failed", code }, op ?? parent.at);
      log({ ...parent, at: op ?? parent.at }, "error", "command.failed", { operation, code });
      op?.end({ outcome: "error", reason: code, data: { status: "failed", code } });
    }));
    return result;
  };

  return intercept(repository, {
    load: ((actor, id) => timed("load", (s) => s.at?.child("application.load") ?? null, () => repository.load(actor, id))) as ApplicationRepository["load"],
    reconcile: ((actor, id, commandId) => timed("reconcile", (s) => s.at?.child("application.reconcile", { commandId }) ?? null, () => repository.reconcile(actor, id, commandId))) as ApplicationRepository["reconcile"],
    execute: ((actor, id, request, context) => {
      const { command, commandId, expectedRevision } = request;
      const at: { fieldId?: string; recordId?: string } = "address" in command ? { fieldId: command.address.fieldId, ...(command.address.recordId ? { recordId: command.address.recordId } : {}) } : {};
      const groupId = "groupId" in command ? command.groupId : undefined;
      return timed("execute", (s) => s.at?.child("application.command", { command: command.type, commandId, expectedRevision, ...at, groupId }) ?? null, () => repository.execute(actor, id, request, context), (s, r: ExecuteResult) => {
        const status = !r.ok ? "refused" : r.replayed ? "duplicate" : "applied";
        const code = r.ok ? undefined : r.code;
        s.signals.metric("app_command", 1, { command: command.type, status, code }, s.at);
        if (r.ok && !r.replayed) {
          const question = command.type === "set_aside" ? command.as : QUESTION_STATUS[command.type];
          if (question) s.signals.metric("form_question", 1, { status: question }, s.at);
          if (command.type === "add_record") s.signals.metric("form_record_added", 1, { groupId }, s.at);
        }
        const data = { command: command.type, commandId, applicationRevision: r.view.revision, expectedRevision, code, ...at, groupId, ...(r.ok ? { candidateId: r.candidateId, recordId: r.recordId ?? at.recordId } : {}) };
        s.at?.set({ applicationRevision: data.applicationRevision, candidateId: data.candidateId });
        if (code === "STALE_REVISION") log(s, "warn", "revision.stale", data);
        else log(s, r.ok ? "info" : "warn", status === "applied" ? (command.type === "propose" ? "candidate.proposed" : "command.applied") : status === "duplicate" ? "command.duplicate" : "command.refused", data);
        return { status, code };
      });
    }) as ApplicationRepository["execute"],
  } as never);
}
