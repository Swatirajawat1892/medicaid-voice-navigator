import type { PersonView } from "@/core/application/view";

/** The same color for the same person everywhere. The name is always next to it. */
export function Avatar({ person, large = false }: { person: PersonView; large?: boolean }) {
  return <span className={`avatar a${(person.number - 1) % 5}${large ? " large" : ""}`} aria-hidden="true">{person.name ? [...person.name][0]!.toUpperCase() : person.number}</span>;
}
