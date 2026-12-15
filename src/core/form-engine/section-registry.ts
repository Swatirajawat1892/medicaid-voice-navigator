import type { SectionDef } from "./types";

export interface SectionRegistry {
  all: readonly SectionDef[];
  get(id: string): SectionDef | undefined;
  /** Position in form order. */
  indexOf(id: string): number;
}

export function createSectionRegistry(sections: readonly SectionDef[]): SectionRegistry {
  const index = new Map(sections.map((s, i) => [s.id, i]));
  return {
    all: sections,
    get: (id) => sections[index.get(id) ?? -1],
    indexOf: (id) => index.get(id) ?? -1,
  };
}
