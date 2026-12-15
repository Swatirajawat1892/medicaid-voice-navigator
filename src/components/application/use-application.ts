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
  /** The application was changed elsewhere and the view was replaced; the last action was not applied. */
  conflict: boolean;
  /** Runs one command against the revision on screen. Calls are queued, so batches stay in order. */
  run: (c: ApplicationCommand) => Promise<CommandOutcome>;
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
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(0);
  const latest = useRef<ApplicationView | null>(null);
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
      try {
        const r = await store.execute(c, latest.current!.revision);
        show(r.view);
        setSaveFailed(false);
        // Never repeated automatically: the person decides again with the latest answers in view.
        setConflict(!r.ok && r.code === "STALE_REVISION");
        return r;
      } catch (e) {
        setSaveFailed(true);
        setConflict(false);
        return { ok: false, code: codeOf(e), needsClarification: false, view: latest.current! };
      } finally {
        setPending((n) => n - 1);
      }
    });
    queue.current = result.catch(() => undefined);
    return result;
  }, [store, show]);

  const app = useMemo((): Application | null => {
    if (!view) return null;
    const groups = new Map(view.sections.flatMap((s) => s.groups).map((g) => [g.groupId, g]));
    const records = new Map([...groups.values()].flatMap((g) => g.records).map((r) => [r.recordId, r]));
    const fields = new Map([...view.sections.flatMap((s) => s.fields), ...[...records.values()].flatMap((r) => r.fields)].map((f) => [f.key, f]));
    const people = new Map(view.people.map((p) => [p.recordId, p]));
    const personOf = (id: string | null): PersonView | null => (id === null ? null : (people.get(id) ?? personOf(records.get(id)?.parentId ?? null)));
    const save: SaveState | null = !store.durable ? null : pending > 0 ? "saving" : saveFailed || conflict ? "failed" : "saved";
    return { view, busy: pending > 0, save, conflict, run, previewRemoval: store.previewRemoval, fields, records, groups, people, personOf };
  }, [view, pending, saveFailed, conflict, run, store]);
  return { app, failed, reload };
}
