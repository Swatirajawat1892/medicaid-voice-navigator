"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApplicationCommand } from "@/core/application/commands";
import type { ApplicationStore, CommandOutcome } from "@/core/application/store";
import type { ApplicationView, FieldView, GroupView, PersonView, RecordView } from "@/core/application/view";

export interface Application {
  view: ApplicationView;
  busy: boolean;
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

/** Null while loading. `failed` means the application could not be loaded at all. */
export function useApplication(store: ApplicationStore): { app: Application | null; failed: boolean; reload: () => void } {
  const [view, setView] = useState<ApplicationView | null>(null);
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(0);
  const latest = useRef<ApplicationView | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const show = useCallback((v: ApplicationView) => {
    latest.current = v;
    setView(v);
  }, []);
  const reload = useCallback(() => {
    store.load().then((v) => { show(v); setFailed(false); }, () => setFailed(true));
  }, [store, show]);
  useEffect(reload, [reload]);

  const run = useCallback((c: ApplicationCommand): Promise<CommandOutcome> => {
    setPending((n) => n + 1);
    const result = queue.current.then(async (): Promise<CommandOutcome> => {
      try {
        const r = await store.execute(c, latest.current!.revision);
        show(r.view);
        return r;
      } catch {
        return { ok: false, code: "UNAVAILABLE", needsClarification: false, view: latest.current! };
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
    return { view, busy: pending > 0, run, previewRemoval: store.previewRemoval, fields, records, groups, people, personOf };
  }, [view, pending, run, store]);
  return { app, failed, reload };
}
