import type { UtteranceTurn } from "@/core/harness/confirmation-evidence";
import { projectApplication, type FieldView } from "@/core/application/view";
import { assessTranscript, type TokenLogprob } from "@/core/transcript/quality";
import type { GroundingInput } from "@/core/voice/grounding";
import { ohioMedicaidRegistry as reg } from "@forms/ohio-medicaid/2025-11";
import { syntheticHousehold } from "@forms/ohio-medicaid/2025-11/synthetic-application";
import { spokenChoices } from "@forms/ohio-medicaid/2025-11/voice";

/** SYNTHETIC. */
export const household = syntheticHousehold();
export const view = projectApplication(reg, household.scenario.state);
export const fieldOf = (fieldId: string, recordId: string | null = null): FieldView =>
  [...view.sections.flatMap((s) => s.fields), ...view.sections.flatMap((s) => s.groups).flatMap((g) => g.records).flatMap((r) => r.fields)].find((f) => f.address.fieldId === fieldId && f.address.recordId === recordId)!;

/** Token probabilities: every word at `p`, or the listed words lower. */
export function turn(transcript: string, seq = 1, low: Record<string, number> = {}): UtteranceTurn {
  const logprobs: TokenLogprob[] = transcript.split(/(?=\s)/).map((token) => ({ token, logprob: Math.log(low[token.trim().replace(/[.,!?]/g, "")] ?? 0.95) }));
  return { userTurnSeq: seq, status: "completed", transcript, quality: assessTranscript(transcript, logprobs), logprobs };
}

export function input(field: FieldView, value: unknown, said: string | UtteranceTurn[], more: Partial<GroundingInput> = {}): GroundingInput {
  const turns = typeof said === "string" ? [turn(said)] : said;
  return { field, value, turns, allTurns: turns, asked: true, amount: null, basisAsked: false, people: view.people, speakerIsPrimary: view.speakerIsPrimary, phrases: spokenChoices[field.address.fieldId] ?? {}, ...more };
}
