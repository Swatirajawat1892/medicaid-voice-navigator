import type { Talk } from "./walk-types";

/** Leaves every earlier question for later, then lets the assistant ask this one. */
export async function goTo(t: Talk, key: string) {
  for (let i = 0; i < 120 && t.c.snapshot().key !== key; i++) {
    const s = t.c.step;
    if (s.kind === "done") throw new Error(`never reached ${key}`);
    t.app.onScreen("field" in s ? { type: "set_aside", address: s.field.address, as: "deferred" } : { type: "set_collection", groupId: s.group.groupId, status: "deferred" });
    await t.c.refresh();
  }
  return t.repeats();
}
