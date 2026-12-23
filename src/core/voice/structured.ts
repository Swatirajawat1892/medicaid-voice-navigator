/**
 * Collects one answer that has several parts, over as many replies as it
 * takes. Generic: address.ts defines the parts of an address; phone numbers,
 * dates or emails could follow the same way.
 *
 * Nothing here is an answer yet. Parts live in the memory of one
 * conversation, for one question of one person, and only the complete value
 * becomes a candidate that is read back and confirmed.
 */
export interface PartDef {
  key: string;
  /** "the ZIP code" */
  name: string;
  /** Asked when only this part is missing. */
  ask: string;
  /** Without it there is no candidate. Others are left out unless the person says them. */
  required: boolean;
  /** What people call it. */
  words: readonly string[];
}
/** value null: the person said there is none. */
export interface Part {
  value: string | null;
  turn: number;
}
/** What one reply says about the parts. `problem`: heard, but not usable, with the reason to tell the person. */
export type Reading = Record<string, { value: string | null } | { problem: string }>;

export class PartsCollector {
  readonly parts = new Map<string, Part>();
  /** The part asked for right now; "which": asked which part is wrong. */
  asking: string | null = null;
  readonly failures = new Map<string, number>();
  /** The newest user turn that was already looked at. */
  readUpTo = -1;
  /** Address only: a street named without its house number ("Neal Street"), kept until the number comes. */
  street: string | null = null;

  constructor(readonly defs: readonly PartDef[], seed: Record<string, string | null> = {}) {
    for (const [k, value] of Object.entries(seed)) if (value !== null && value !== "") this.parts.set(k, { value, turn: 0 });
  }
  /** Takes over every usable part. The latest statement wins. Returns the first problem and whether anything changed. */
  apply(reading: Reading, turn: number): { changed: string[]; problem: { key: string; say: string } | null } {
    const changed: string[] = [];
    let problem: { key: string; say: string } | null = null;
    for (const d of this.defs) {
      const r = reading[d.key];
      if (!r) continue;
      if ("problem" in r) {
        problem ??= { key: d.key, say: r.problem };
        // A part that was just corrected, but not understood, is open again.
        if (this.asking === d.key) this.parts.delete(d.key);
        continue;
      }
      if (r.value === null && d.required) continue;
      if (this.parts.get(d.key)?.value !== r.value || !this.parts.has(d.key)) changed.push(d.key);
      this.parts.set(d.key, { value: r.value, turn });
      this.failures.delete(d.key);
    }
    return { changed, problem };
  }
  missing(): PartDef | null {
    return this.defs.find((d) => d.required && !this.parts.get(d.key)?.value) ?? null;
  }
  def(key: string): PartDef {
    return this.defs.find((d) => d.key === key)!;
  }
  /** The part somebody names: "the zip code is wrong". */
  named(words: readonly string[]): PartDef | null {
    const text = ` ${words.join(" ")} `;
    const hits = this.defs.filter((d) => d.words.some((w) => text.includes(` ${w} `)));
    return hits.length === 1 ? hits[0]! : null;
  }
  fail(key: string): number {
    const n = (this.failures.get(key) ?? 0) + 1;
    this.failures.set(key, n);
    return n;
  }
  value(): Record<string, string> {
    return Object.fromEntries([...this.parts].filter((x): x is [string, { value: string; turn: number }] => x[1].value !== null).map(([k, p]) => [k, p.value]));
  }
  /** For diagnostics: which parts there are, never what they are. */
  completion(): string {
    return this.defs.map((d) => `${d.key}:${!this.parts.has(d.key) ? (d.required ? "missing" : "not_said") : this.parts.get(d.key)!.value === null ? "none" : "ok"}`).join(" ");
  }
}
