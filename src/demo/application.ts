import { applyCommand, type ApplicationCommand } from "@/core/application/commands";
import type { ExecuteResult } from "@/core/application/repository";
import type { ApplicationStore } from "@/core/application/store";
import { projectApplication } from "@/core/application/view";
import { type FormState, type Provenance, removalImpact } from "@/core/form-engine";
import type { ApplicationPort } from "@/core/voice/conversation";
import { ohioMedicaidRegistry as registry } from "@forms/ohio-medicaid/2025-11";

/**
 * SYNTHETIC. One application in this page's memory, used by the page and by
 * the simulated call. Same form engine, commands and revision check as the
 * saved application; nothing is stored, so it never counts as saved.
 */
export interface DemoApplication {
  store: ApplicationStore;
  port: ApplicationPort;
}

export function createDemoApplication(initial: FormState, asOf: string): DemoApplication {
  let state = initial;
  const applied = new Map<string, { candidateId?: string; recordId?: string }>();
  const view = () => projectApplication(registry, state);
  const apply = (command: ApplicationCommand, expectedRevision: number, commandId: string | null, provenance: Provenance): ExecuteResult => {
    const before = commandId === null ? undefined : applied.get(commandId);
    if (before) return { ok: true, view: view(), ...before, replayed: true };
    if (expectedRevision !== state.revision) return { ok: false, code: "STALE_REVISION", needsClarification: false, view: view() };
    const r = applyCommand(registry, state, command, { asOf, provenance });
    if (!r.ok) return { ...r, view: view() };
    state = r.state;
    const ids = { ...(r.candidateId ? { candidateId: r.candidateId } : {}), ...(r.recordId ? { recordId: r.recordId } : {}) };
    if (commandId !== null) applied.set(commandId, ids);
    return { ok: true, view: view(), ...ids, replayed: false };
  };
  return {
    store: {
      durable: false,
      load: async () => view(),
      execute: async (command, expectedRevision) => apply(command, expectedRevision, null, { source: "typed" }),
      previewRemoval: async (recordId) => removalImpact(registry, state, recordId),
    },
    port: {
      load: async () => view(),
      revision: async () => state.revision,
      execute: async (command, o) => apply(command, o.expectedRevision, o.commandId, { source: "user_statement", evidenceRef: `demo:${o.turnId}` }),
      reconcile: async (commandId) => {
        const ids = applied.get(commandId);
        return { view: view(), command: ids ? { applied: true, ...ids } : { applied: false } };
      },
    },
  };
}
