"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { createDemoApplication } from "@/demo/application";
import { type Chapter, CHAPTERS } from "@/demo/chapters";
import { SYNTHETIC_AS_OF } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { ApplicationShell } from "../application/ApplicationApp";
import { Icon } from "../application/Icon";
import type { Application } from "../application/use-application";
import { VoiceWorkspace } from "../application/Workspace";
import { useDemoSession } from "./use-demo-session";

/** What "Correct an answer" changes, if it is confirmed already: the first one that is. */
const CORRECTIONS = [
  { key: "applicant.phone", raw: "(614) 555-0199", done: "phone number to (614) 555-0199" },
  { key: "applicant.last_name", raw: "Sample", done: "last name to Sample" },
] as const;

/**
 * The simulated demo. Everything on screen is the real application page with
 * the real form engine and conversation rules; the provider, the caller and
 * the storage are simulated (src/demo).
 */
export function DemoApp() {
  const [chapter, setChapter] = useState<Chapter>(CHAPTERS[0]!);
  const [run, setRun] = useState(0);
  const [fast, setFast] = useState(false);
  /** In the bar, which stays when another part is opened. */
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const open = (c: Chapter) => { setChapter(c); setRun(run + 1); };
  return (
    <div className="demo">
      <div className="demo-bar" role="region" aria-label="Simulated demo">
        <p><strong>Simulated demo.</strong> No AI, no microphone, no sound. Invented people. Nothing is saved or sent.</p>
        <div className="demo-chapters" role="group" aria-label="Parts of the demo">
          {CHAPTERS.map((c, i) => <button key={c.id} type="button" aria-pressed={c.id === chapter.id} title={c.about} onClick={() => open(c)}>{i + 1}. {c.title}</button>)}
          <button type="button" aria-pressed={fast} onClick={() => setFast(!fast)}>Faster</button>
        </div>
        <div className="demo-correct" ref={setSlot} />
      </div>
      <DemoRun key={run} chapter={chapter} speed={fast ? 2.5 : 1} slot={slot} />
    </div>
  );
}

function DemoRun({ chapter, speed, slot }: { chapter: Chapter; speed: number; slot: HTMLElement | null }) {
  const router = useRouter();
  const demo = useMemo(() => createDemoApplication(chapter.start(), SYNTHETIC_AS_OF), [chapter]);
  const session = useDemoSession(demo, chapter.persona, speed);
  const leave = useCallback(() => router.push("/application"), [router]);
  return (
    <ApplicationShell store={demo.store} onLeave={leave}>
      {(app) => (
        <>
          <VoiceWorkspace app={app} session={session} simulated onLeave={leave} initialScreen={chapter.screen} />
          {slot && createPortal(<Correction app={app} />, slot)}
        </>
      )}
    </ApplicationShell>
  );
}

/** Changes a confirmed answer the way a person does on the form: the same two commands, with the page's revision. */
function Correction({ app }: { app: Application }) {
  const [done, setDone] = useState<string | null>(null);
  const next = CORRECTIONS.find((c) => app.fields.get(c.key)?.confirmed != null && app.fields.get(c.key)!.confirmed !== c.raw);
  if (!next && !done) return null;
  const correct = async () => {
    if (!next) return;
    const { address } = app.fields.get(next.key)!;
    const p = await app.run({ type: "propose", address, raw: next.raw });
    const r = p.ok ? await app.run({ type: "confirm", address, candidateId: p.candidateId! }) : p;
    setDone(r.ok ? `Changed the ${next.done}, as if typed on the form.` : "That could not be changed just now. Please try again.");
  };
  return (
    <>
      {next && <button type="button" disabled={app.busy} onClick={() => void correct()}><Icon name="pencil" />Correct an answer by hand</button>}
      <p role="status">{done}</p>
    </>
  );
}
