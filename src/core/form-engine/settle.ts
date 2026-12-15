import type { FormRegistry } from "./field-registry";
import { activeRecords, createEvaluator } from "./rule-evaluator";
import { type Answer, answerKey, type FormState, parseAnswerKey } from "./types";

/**
 * Runs after every change that can affect other answers. Nothing is deleted:
 *  - a list that is no longer complete, or no longer applies, is reopened, so
 *    "no more" has to be said again;
 *  - a confirmed answer whose branch became inactive is marked, so it is
 *    reviewed instead of silently reused if the branch comes back;
 *  - answers relative to the primary person are marked when that person is
 *    removed or replaced.
 * `touched` is the answer just given; it is current by definition.
 */
export function settle(registry: FormRegistry, before: FormState, after: FormState, touched?: string): FormState {
  let state = after;
  const first = createEvaluator(registry, after);
  const reopen = Object.keys(after.collections).filter((g) => after.collections[g] === "complete" && registry.group(g) && (first.group(g) === "not_applicable" || !first.collectionComplete(g)));
  if (reopen.length) state = { ...state, collections: { ...state.collections, ...Object.fromEntries(reopen.map((g) => [g, "open" as const])) } };

  const was = createEvaluator(registry, before);
  const now = reopen.length ? createEvaluator(registry, state) : first;
  const people = registry.form.parties?.people;
  const primary = (s: FormState) => people && activeRecords(s, people.group).find((r) => r.tag === people.primaryTag)?.recordId;
  const replaced = primary(before) !== undefined && primary(before) !== primary(state);

  const marked: Record<string, Answer> = {};
  for (const [key, a] of Object.entries(state.answers)) {
    if (key === touched || a.recheck || !(a.confirmed || a.status === "not_applicable")) continue;
    const at = parseAnswerKey(key);
    const field = registry.field(at.fieldId);
    if (!field || (at.recordId !== null && state.records[at.recordId]?.removed)) continue;
    if (replaced && field.relativeToPrimary) marked[answerKey(at)] = { ...a, recheck: "PRIMARY_PERSON_CHANGED" };
    else if (was.field(at) !== "not_applicable" && now.field(at) === "not_applicable") marked[answerKey(at)] = { ...a, recheck: "BRANCH_REACTIVATED" };
  }
  return Object.keys(marked).length ? { ...state, answers: { ...state.answers, ...marked } } : state;
}
