import { describe, expect, it } from "vitest";
import { Spelling } from "@/core/voice/spelling";
import { turn } from "./fixtures";

/**
 * TASK-REL-003, last review. Letters that answer "Which letters come after ...?" are put into the gap only where that is the one
 * possible reading. A letter next to the gap that looks like a repeat may be a real double letter, so nothing is dropped as a
 * repeat unless the length of the name proves it, and nothing is reordered. A part answer leaves the rest of the gap open.
 * Otherwise the whole name is spelled again. SYNTHETIC transcripts.
 */
let seq = 0;
/** A spelling with a gap where the user's letters were not understood, and the question for it heard to the end. */
function gapAfter(name: string | null, before: string, after = "") {
  const s = new Spelling("k");
  s.take(turn(name ? `${name}, ${before}` : before, ++seq));
  s.missed();
  if (after) s.take(turn(after, ++seq)); // said before the question was heard: goes after the gap
  expect(s.next()).toMatchObject({ kind: "gap" });
  s.gapAskHeard(seq);
  return s;
}
const answer = (s: Spelling, letters: string) => { s.take(turn(letters, ++seq)); return s; };
const word = (s: Spelling) => s.letters.map((l) => l.ch).join("");

describe("double letters next to a gap are not dropped", () => {
  it("Anna: \"A, N\", gap, then \"N, A\" could be ANNA or ANA: spell it again", () => {
    const s = answer(gapAfter("Anna", "A, N"), "N, A");
    expect(s.ready).toBe(false);
    expect(s.next()).toEqual({ kind: "unresolved" });
    expect(word(s)).toBe(""); // started again, nothing kept that could be in the wrong place
    expect(answer(s, "A, N, N, A").ready).toBe(true);
    expect(word(s)).toBe("ANNA");
  });
  it("Anna without the name said: no length to decide by, so spell it again", () => {
    const s = answer(gapAfter(null, "A, N"), "N, A");
    expect(s.next()).toEqual({ kind: "unresolved" });
  });
  it("Hannah: \"H, A\", gap, \"N, N, A, H\": the only reading", () => {
    const s = answer(gapAfter("Hannah", "H, A"), "N, N, A, H");
    expect(word(s)).toBe("HANNAH");
    expect(s.ready).toBe(true);
  });
  it("Hannah: \"H, A, N\", gap, \"N, A, H\" could be HANNAH or HANAH: spell it again", () => {
    expect(answer(gapAfter("Hannah", "H, A, N"), "N, A, H").next()).toEqual({ kind: "unresolved" });
  });
  it("Hannah: \"H\", gap, then \"N, A, H\" heard after it, and \"A, N\": HANNAH, or HAN with a letter still missing: spell it again", () => {
    expect(answer(gapAfter("Hannah", "H", "N, A, H"), "A, N").next()).toEqual({ kind: "unresolved" });
  });
  it("Hannah: \"H\", gap, \"N, A, H\" after it, and \"A, N, N\": the only reading that fits", () => {
    const s = answer(gapAfter("Hannah", "H", "N, A, H"), "A, N, N");
    expect(word(s)).toBe("HANNAH");
    expect(s.ready).toBe(true);
  });
  it("a letter said again at the edge, where only one reading has the name's length, is not doubled", () => {
    expect(word(answer(gapAfter("Emily", "E, M", "L, Y"), "I, L"))).toBe("EMILY");
    expect(word(answer(gapAfter("Emily", "E"), "E, M, I, L, Y"))).toBe("EMILY");
  });
  it("Emily: \"E\", gap, \"E, M\" could be E-M... or E-E-M...: spell it again", () => {
    expect(answer(gapAfter("Emily", "E", "L, Y"), "E, M").next()).toEqual({ kind: "unresolved" });
  });
});

describe("a part answer does not close the gap", () => {
  it("Emily: \"E\", gap, \"M, I\": the rest is still asked for after I", () => {
    const s = answer(gapAfter("Emily", "E"), "M, I");
    expect(s.ready).toBe(false);
    expect(s.next()).toEqual({ kind: "gap", before: ["E", "M", "I"] });
    s.gapAskHeard(seq);
    expect(answer(s, "L, Y").ready).toBe(true);
    expect(word(s)).toBe("EMILY");
  });
  it("Emily with letters after the gap: \"E\", gap, \"L, Y\", then \"M\": still one missing, between M and L", () => {
    const s = answer(gapAfter("Emily", "E", "L, Y"), "M");
    expect(s.next()).toEqual({ kind: "gap", before: ["E", "M"] });
    s.gapAskHeard(seq);
    expect(word(answer(s, "I"))).toBe("EMILY");
  });
  it("too many letters for the gap: spell it again, nothing is cut off", () => {
    expect(answer(gapAfter("Emily", "E", "L, Y"), "M, I, X").next()).toEqual({ kind: "unresolved" });
  });
  it("a correction inside a gap answer cannot be placed: spell it again", () => {
    expect(answer(gapAfter("Emily", "E"), "M, no, N").next()).toEqual({ kind: "unresolved" });
  });
  it("without the name said, the answer closes the gap only where it cannot overlap; the letters are said back", () => {
    const s = answer(gapAfter(null, "E"), "M, I, L, Y");
    expect(word(s)).toBe("EMILY");
    expect(s.next()).toEqual({ kind: "go_on" });
  });
});
