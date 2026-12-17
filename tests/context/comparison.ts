import { estimate, loadPrices } from "@/cost/pricing";
import { percentile } from "@/cost/report";
import { confirmationPlan } from "@forms/ohio-medicaid/2025-11/confirmation";
import { simulatedCall, talkThrough } from "./simulated-call";

/** The same synthetic callers in both modes. Nothing is sent anywhere: token counts are ESTIMATES of the simulation. */
export const YES = ["parties.contact_is_person_1", "parties.respondent_role=contact_person", "person.wants_health_coverage", "person.is_us_citizen_or_national", "person.plans_to_file_taxes", "person.claims_dependents", "person.in_school", "applicant.mailing_address_differs", "applicant.wants_email", "income.employment_statuses=employed", "income.varies_month_to_month", "coverage.anyone_enrolled"];
export const FIXTURES = {
  "one person, whole application": { turns: 400, yes: ["parties.contact_is_person_1", "parties.respondent_role=contact_person", "person.is_us_citizen_or_national"] },
  "four people and a job, whole application": { turns: 600, yes: YES, members: ["son", "daughter", "husband"] },
  "with questions, corrections and references": { turns: 130, yes: YES, members: ["son"], extra: { 12: { say: "What does that mean?" }, 30: { say: "Actually, that last one is wrong." }, 45: { say: "Same as before." }, 60: { say: "What did I say earlier?" }, 80: { say: "What does that mean?" }, 100: { say: "Didn't I already tell you?" } } },
} as const;
const MODEL = "gpt-realtime-2.1";
/** 20 tokens per second of the assistant's voice (OpenAI's cost guide), at 2.5 words per second. */
const speech = (s: string) => Math.ceil((s.split(/\s+/).length / 2.5) * 20);

export async function measure(fixture: keyof typeof FIXTURES, context: "full" | "bounded") {
  const t = await simulatedCall({ context, plan: confirmationPlan });
  await talkThrough(t, FIXTURES[fixture]);
  const prices = loadPrices({});
  const rows = t.requests.map((r) => {
    const input = r.inputText + r.inputAudio;
    const usage = { inputTokens: input, inputText: r.inputText, inputAudio: r.inputAudio, cached: 0, cachedAudio: 0, outputTokens: 0, outputText: 0, outputAudio: 0 };
    return { input, alone: r.refs?.length === 0 && r.toolChoice === "none", selected: r.refs !== undefined, usd: estimate(prices, MODEL, usage).usd ?? 0 };
  });
  const spoken = t.items.filter((i) => i.kind === "assistant").reduce((n, i) => n + speech(i.said ?? ""), 0);
  const inputUsd = rows.reduce((n, r) => n + r.usd, 0), usd = inputUsd + (spoken * 64) / 1e6;
  const others = rows.filter((r) => !r.alone), quarter = Math.ceil(others.length / 4);
  const mean = (rs: typeof rows) => (rs.length ? Math.round(rs.reduce((n, r) => n + r.input, 0) / rs.length) : 0);
  const { commands } = t.app.s, confirmed = commands.filter((c) => c.type === "confirm").length;
  return {
    userTurns: t.userTurns, replies: rows.length, done: t.conversation.step.kind === "done", confirmed, commands: JSON.stringify(commands.map((c) => ("candidateId" in c ? { ...c, candidateId: "" } : c))),
    withConversation: others.length, averageInput: mean(rows), averageOthers: mean(others), medianOthers: percentile(others.map((r) => r.input), 0.5) ?? 0,
    maxInput: Math.max(...rows.map((r) => r.input)), maxSelected: Math.max(0, ...rows.filter((r) => r.selected).map((r) => r.input)),
    firstQuarter: mean(others.slice(0, quarter)), lastQuarter: mean(others.slice(-quarter)), inputUsd, usd, perConfirmed: usd / confirmed,
    whole: t.timeline("context_selected").filter((e) => e.status === "whole").map((e) => e.reason!),
  };
}
export type Measured = Awaited<ReturnType<typeof measure>>;
