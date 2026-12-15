import { createFormState, type FormRegistry, type FormState, removalImpact, type RemovalImpact } from "@/core/form-engine";
import { applyCommand, type ApplicationCommand, type CommandCode } from "./commands";
import { type ApplicationView, projectApplication } from "./view";

/**
 * Failures of the store itself, as opposed to commands the form engine refuses.
 * UNAVAILABLE: no usable answer, so a command may or may not have been applied.
 * RECOVERED: nothing was done now; an earlier, uncertain command turned out to
 * have been applied, and the person has to look at the result first.
 */
export type StoreCode = "STALE_REVISION" | "COMMAND_ID_REUSED" | "ARCHIVED" | "NOT_FOUND" | "NO_SESSION" | "UNSUPPORTED_SCHEMA_VERSION" | "WRONG_ADDRESS" | "RECOVERED" | "UNAVAILABLE";

/** Thrown when the store cannot give a current view at all. */
export class StoreError extends Error {
  constructor(public readonly code: StoreCode) {
    super(code);
    this.name = "StoreError";
  }
}

export type CommandOutcome =
  | { ok: true; view: ApplicationView; candidateId?: string; recordId?: string }
  /** `view` is the current state: on STALE_REVISION the caller shows it and the person decides again. */
  | { ok: false; code: CommandCode | StoreCode; needsClarification: boolean; view: ApplicationView };

/**
 * The only thing the UI knows about where an application lives. Asynchronous
 * and revision-checked. The application page uses the server-backed store
 * (components/application/server-store.ts). The UI receives a projected view,
 * never the state itself.
 */
export interface ApplicationStore {
  /** True when a successful result means the change is saved permanently. Only then may the UI say "Saved". */
  readonly durable: boolean;
  load(): Promise<ApplicationView>;
  execute(command: ApplicationCommand, expectedRevision: number): Promise<CommandOutcome>;
  /**
   * After execute failed with UNAVAILABLE: the current state, and whether that
   * command was applied. Stores whose execute can fail like that must have it.
   */
  reconcile?(): Promise<{ view: ApplicationView; command: { applied: false } | { applied: true; candidateId?: string; recordId?: string } }>;
  /** What removing a record would affect; null if it does not exist. */
  previewRemoval(recordId: string): Promise<RemovalImpact | null>;
}

/**
 * For tests and developer fixtures only: keeps one application in memory and
 * saves nothing. Never used as a fallback when the database is unavailable.
 */
export function createInMemoryStore(registry: FormRegistry, opts: { asOf: string; initial?: FormState }): ApplicationStore {
  let state = opts.initial ?? createFormState(registry);
  const view = () => projectApplication(registry, state);
  return {
    durable: false,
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
