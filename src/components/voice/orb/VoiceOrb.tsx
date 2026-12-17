"use client";

import { useEffect, useRef, useState } from "react";
import type { VoiceState } from "../voice-state";
import { createOrbRenderer } from "./orb-renderer";
import { orbScenes } from "./orb-scenes";

/** About 40 frames a second: smooth enough for slow lines, and easier on a tablet's battery. */
const FRAME_MS = 24;
const REDUCED = "(prefers-reduced-motion: reduce)";

/**
 * The assistant's presence. Decoration only: the state is always written next
 * to it. Stands still with reduced motion, and stops drawing when it can't be
 * seen. Without WebGL a still drawing is shown.
 */
export function VoiceOrb({ state, className = "" }: { state: VoiceState; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [still, setStill] = useState(false);
  const current = useRef(state);
  const redraw = useRef<() => void>(() => undefined);

  useEffect(() => {
    current.current = state;
    redraw.current();
  }, [state]);

  useEffect(() => {
    const el = canvas.current!;
    const renderer = createOrbRenderer(el);
    if (!renderer) {
      setStill(true);
      return;
    }
    const motion = window.matchMedia(REDUCED);
    let frame = 0, last = 0, visible = true;
    const once = () => renderer.draw(orbScenes[current.current], 0, true);
    const loop = (t: number) => {
      frame = requestAnimationFrame(loop);
      if (t - last < FRAME_MS) return;
      renderer.draw(orbScenes[current.current], Math.min(0.1, (t - last) / 1000), false);
      last = t;
    };
    const update = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (motion.matches) once();
      else if (visible && !document.hidden) {
        last = performance.now();
        frame = requestAnimationFrame(loop);
      }
    };
    redraw.current = () => { if (motion.matches) once(); };
    const sizes = new ResizeObserver(() => {
      renderer.resize(el.clientWidth, Math.min(2, window.devicePixelRatio || 1));
      if (frame === 0) once();
    });
    const seen = new IntersectionObserver(([e]) => { visible = e!.isIntersecting; update(); });
    const lost = (e: Event) => { e.preventDefault(); cancelAnimationFrame(frame); setStill(true); };
    sizes.observe(el);
    seen.observe(el);
    motion.addEventListener("change", update);
    document.addEventListener("visibilitychange", update);
    el.addEventListener("webglcontextlost", lost);
    update();
    return () => {
      cancelAnimationFrame(frame);
      redraw.current = () => undefined;
      sizes.disconnect();
      seen.disconnect();
      motion.removeEventListener("change", update);
      document.removeEventListener("visibilitychange", update);
      el.removeEventListener("webglcontextlost", lost);
      renderer.dispose();
    };
  }, []);

  const { from, to } = orbScenes[state];
  return (
    <div className={`orb ${className}`} data-state={state} aria-hidden="true">
      <div className="orb-glow" style={{ background: `radial-gradient(closest-side, ${from}4d, ${from}1c 55%, transparent)` }} />
      {still ? (
        <svg viewBox="-100 -100 200 200" fill="none" stroke={to}>
          {Array.from({ length: 12 }, (_, i) => <ellipse key={i} rx="72" ry={14 + (i % 4) * 14} transform={`rotate(${i * 30})`} strokeOpacity={0.25 + (i % 3) * 0.2} strokeWidth=".8" strokeDasharray={state === "disconnected" || state === "reconnecting" ? "6 5" : undefined} />)}
        </svg>
      ) : <canvas ref={canvas} />}
    </div>
  );
}
