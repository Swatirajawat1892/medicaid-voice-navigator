import { createFormState, type FormRegistry, type FormState, removalImpact, type RemovalImpact } from "@/core/form-engine";
import { applyCommand, type ApplicationCommand, type CommandCode } from "./commands";
import { type ApplicationView, projectApplication } from "./view";

export type CommandOutcome =
  | { ok: true; view: ApplicationView; candidateId?: string; recordId?: string }
  /** `view` is the current state: on STALE_REVISION the caller shows it and the person decides again. */
  | { ok: false; code: CommandCode | "STALE_REVISION" | "UNAVAILABLE"; needsClarification: boolean; view: ApplicationView };

/**
 * The only thing the UI knows about where an application lives. Asynchronous
 * and revision-checked, so TASK-003C can replace the in-memory version with a
 * client for server-owned state without changing a component. The UI receives
 * a projected view, never the state itself.
 */
export interface ApplicationStore {
  load(): Promise<ApplicationView>;
  execute(command: ApplicationCommand, expectedRevision: number): Promise<CommandOutcome>;
  /** What removing a record would affect; null if it does not exist. */
  previewRemoval(recordId: string): Promise<RemovalImpact | null>;
}

/**
 * Keeps one application in memory. Nothing is written to disk, the network or
 * browser storage: reloading the page starts over.
 */
export function createInMemoryStore(registry: FormRegistry, opts: { asOf: string; initial?: FormState }): ApplicationStore {
  let state = opts.initial ?? createFormState(registry);
  const view = () => projectApplication(registry, state);
  return {
    load: async () => view(),
    execute: async (command, expectedRevision) => {
      if (expectedRevision !== state.revision) return { ok: false, code: "STALE_REVISION", needsClarification: false, view: view() };
      const r = applyCommand(registry, state, command, { asOf: opts.asOf, provenance: { source: "typed" } });
      if (!r.ok) return { ...r, view: view() };
      state = r.state;
      return { ok: true, view: view(), ...(r.candidateId ? { candidateId: r.candidateId } : {}), ...(r.recordId ? { recordId: r.recordId } : {}) };
    },
    previewRemoval: async (recordId) => removalImpact(registry, state, recordId),
  };
}
