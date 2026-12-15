"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApplicationCommand } from "@/core/application/commands";
import { type ApplicationStore, type CommandOutcome, type StoreCode, StoreError } from "@/core/application/store";
import type { ApplicationView, FieldView, GroupView, PersonView, RecordView } from "@/core/application/view";

/** saved: the store confirmed it. failed: the last action was not saved, or it is not known whether it was. */
export type SaveState = "saved" | "saving" | "failed";

export interface Application {
  view: ApplicationView;
  busy: boolean;
  /** Null when the store does not save permanently. */
  save: SaveState | null;
  /**
   * The view was replaced and the person should look before going on.
   * conflict: changed elsewhere, the last action was not applied.
   * recovered: an earlier action that seemed to fail had been saved after all.
   */
  notice: "conflict" | "recovered" | null;
  /** Runs one command against the revision on screen. Calls are queued, so batches stay in order. */
  run: (c: ApplicationCommand) => Promise<CommandOutcome>;
  /** Fetches the saved state again, after everything already in progress. An older answer never replaces a newer view. */
  sync: () => Promise<void>;
  previewRemoval: ApplicationStore["previewRemoval"];
  fields: Map<string, FieldView>;
  records: Map<string, RecordView>;
  groups: Map<string, GroupView>;
  people: Map<string, PersonView>;
  /** The person a record belongs to, if any. */
  personOf: (recordId: string | null) => PersonView | null;
}

const codeOf = (e: unknown): StoreCode => (e instanceof StoreError ? e.code : "UNAVAILABLE");

/** Null while loading. `failed` says why the application could not be loaded at all. */
export function useApplication(store: ApplicationStore): { app: Application | null; failed: StoreCode | null; reload: () => void } {
  const [view, setView] = useState<ApplicationView | null>(null);
  const [failed, setFailed] = useState<StoreCode | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [notice, setNotice] = useState<Application["notice"]>(null);
  const [pending, setPending] = useState(0);
  const latest = useRef<ApplicationView | null>(null);
  /** A command may or may not have been applied, and the store could not be asked yet. */
  const uncertain = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const show = useCallback((v: ApplicationView) => {
    latest.current = v;
    setView(v);
  }, []);
  const reload = useCallback(() => {
    store.load().then((v) => { show(v); setFailed(null); }, (e: unknown) => setFailed(codeOf(e)));
  }, [store, show]);
  useEffect(reload, [reload]);

  const run = useCallback((c: ApplicationCommand): Promise<CommandOutcome> => {
    setPending((n) => n + 1);
    const result = queue.current.then(async (): Promise<CommandOutcome> => {
      const failed = (code: StoreCode): CommandOutcome => {
        setSaveFailed(true);
        setNotice(null);
        return { ok: false, code, needsClarification: false, view: latest.current! };
      };
      /** Asks what really happened. Nothing else is sent until this has worked. */
      const reconcile = async () => {
        uncertain.current = true;
        const before = latest.current!.revision;
        const r = store.reconcile ? await store.reconcile() : { view: await store.load(), command: { applied: false as const } };
        uncertain.current = false;
        show(r.view);
        return { ...r, changed: r.view.revision !== before };
      };
      try {
        if (uncertain.current) {
          const r = await reconcile();
          // The person chose this action while looking at an older state, so they decide again.
          if (r.command.applied || r.changed) {
            setSaveFailed(false);
            setNotice(r.command.applied ? "recovered" : "conflict");
            return { ok: false, code: r.command.applied ? "RECOVERED" : "STALE_REVISION", needsClarification: false, view: r.view };
          }
        }
        const r = await store.execute(c, latest.current!.revision);
        show(r.view);
        setSaveFailed(false);
        // Never repeated automatically: the person decides again with the latest answers in view.
        setNotice(!r.ok && r.code === "STALE_REVISION" ? "conflict" : null);
        return r;
      } catch (e) {
        if (codeOf(e) !== "UNAVAILABLE" || uncertain.current) return failed(codeOf(e));
        try {
          const r = await reconcile();
          if (r.command.applied) {
            // It was saved; only the answer got lost.
            setSaveFailed(false);
            setNotice(null);
            const { candidateId, recordId } = r.command;
            return { ok: true, view: r.view, ...(candidateId ? { candidateId } : {}), ...(recordId ? { recordId } : {}) };
          }
          if (!r.changed) return failed("UNAVAILABLE");
          setSaveFailed(false);
          setNotice("conflict");
          return { ok: false, code: "STALE_REVISION", needsClarification: false, view: r.view };
        } catch {
          return failed("UNAVAILABLE");
        }
      } finally {
        setPending((n) => n - 1);
      }
    });
    queue.current = result.catch(() => undefined);
    return result;
  }, [store, show]);

  const sync = useCallback((): Promise<void> => {
    const result = queue.current.then(async () => {
      const v = await store.load();
      if (v.revision > (latest.current?.revision ?? -1)) show(v);
    });
    queue.current = result.catch(() => undefined);
    return result.catch(() => undefined);
  }, [store, show]);

  const app = useMemo((): Application | null => {
    if (!view) return null;
    const groups = new Map(view.sections.flatMap((s) => s.groups).map((g) => [g.groupId, g]));
    const records = new Map([...groups.values()].flatMap((g) => g.records).map((r) => [r.recordId, r]));
    const fields = new Map([...view.sections.flatMap((s) => s.fields), ...[...records.values()].flatMap((r) => r.fields)].map((f) => [f.key, f]));
    const people = new Map(view.people.map((p) => [p.recordId, p]));
    const personOf = (id: string | null): PersonView | null => (id === null ? null : (people.get(id) ?? personOf(records.get(id)?.parentId ?? null)));
    const save: SaveState | null = !store.durable ? null : pending > 0 ? "saving" : saveFailed || notice === "conflict" ? "failed" : "saved";
    return { view, busy: pending > 0, save, notice, run, sync, previewRemoval: store.previewRemoval, fields, records, groups, people, personOf };
  }, [view, pending, saveFailed, notice, run, sync, store]);
  return { app, failed, reload };
}
