"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";

/** Modal for actions that need a deliberate second step. Focus starts on the safe choice. */
export function ConfirmDialog({ title, confirmLabel, cancelLabel, onConfirm, onCancel, children }: { title: string; confirmLabel: string; cancelLabel: string; onConfirm: () => void; onCancel: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onCancel(); }}>
      <h2 id={id}>{title}</h2>
      {children}
      <div className="actions">
        <button type="button" autoFocus onClick={onCancel}>{cancelLabel}</button>
        <button type="button" className="danger" onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </dialog>
  );
}
