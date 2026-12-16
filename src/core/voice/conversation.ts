import type { ApplicationCommand } from "../application/commands";
import { isClarificationReason } from "../application/clarification";
import type { CommandStatus, ExecuteResult } from "../application/repository";
import type { ApplicationView, FieldView } from "../application/view";
import type { FormRegistry } from "../form-engine";
import { evaluateEvidence, normalizeWords, type UtteranceTurn } from "../harness/confirmation-evidence";
import { resolveNameEvidence } from "../harness/name-evidence";
import { valueTokenMinProb } from "../transcript/quality";
import { asksCurrent, buildContext, correctable, type VoiceContext } from "./context";
import { ground, type GroundingInput, readPeople, soundsLikeAnswer, voiceSupport } from "./grounding";
import { asksForSomething, ownerOf } from "./prompts";
import { buildReadBack, type ReadBack, saysBack, speakable } from "./read-back";
import { asksToHearQuestion, readAmounts, readDigits, readPayBasis, readPlainYesNo, readPostpone, readYesNo } from "./speech";
import { currentStep, indexView, screenOnly, type Step, type ViewIndex } from "./steps";
import { APPLICATION_TOOLS, type ApplicationToolName, isApplicationTool } from "./tools";

/** The saved application as one conversation may use it. Actor, application and provenance are fixed inside. */
export interface ApplicationPort {
  load(): Promise<ApplicationView>;
  revision(): Promise<number>;
  execute(command: ApplicationCommand, o: { commandId: string; expectedRevision: number; turnId: string }): Promise<ExecuteResult>;
  reconcile(commandId: string): Promise<{ view: ApplicationView; command: CommandStatus }>;
}
/** The permission for this conversation ended. The session must stop. */
export class AccessEndedError extends Error {
  constructor() {
    super("ACCESS_ENDED");
    this.name = "AccessEndedError";
  }
}

/** Metadata only: never an answer, a transcript or a name. */
export interface ConversationEvent {
  kind: "context_built" | "grounding" | "command" | "confirmation" | "read_back" | "application_changed" | "applicability_changed" | "focus" | "outcome_unclear" | "sensitive_number_ignored" | "question" | "uncertain_speech_ignored";
  code?: string;
  status?: string;
  fieldId?: string;
  recordId?: string;
  version?: number;
  durationMs?: number;
  reason?: string;
}

export interface ConversationDeps {
  registry: FormRegistry;
  port: ApplicationPort;
  phrases: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  /** Stable command ID for one intended action: the same input always gives the same ID. */
  commandId: (action: string) => string;
  record: (e: ConversationEvent) => void;
  clock?: () => number;
}

export interface Reply {
  instructions: string;
  tools: VoiceContext["tools"];
  toolChoice: "none" | "auto" | { type: "function"; name: ApplicationToolName };
  /** The user's last words contain a number that must not be collected: remove them from the model's memory. */
  forget: boolean;
  forced: boolean;
  /** One given sentence: can be spoken without the conversation so far. */
  standalone: boolean;
}

export interface ToolCall {
  callId: string;
  name: string;
  rawArguments: unknown;
  /** Accepted user turns up to the one this reply answers. */
  turns: readonly UtteranceTurn[];
  /** The user said something newer. */
  stale: boolean;
}
export interface ToolOutcome {
  output: Record<string, unknown>;
  ok: boolean;
  code: string | null;
  replayed: boolean;
}

interface ReadBackRecord {
  key: string;
  /** The candidate, or `review:` and the key for a kept answer. */
  id: string;
  revision: number;
  /** User turn after which the reply finished playing; null until then. */
  deliveredAtTurn: number | null;
}
interface ReplyRecord {
  step: Step;
  revision: number;
  basisTurn: number;
  asksBasis: boolean;
  readBackId: string | null;
  readBack: ReadBack | null;
  expects: VoiceContext["expects"];
  context: VoiceContext;
  /** The read-back was really said. */
  said: boolean;
  /** This reply marked its question as asked; `before`: what was there earlier, for when it turns out to be cut off. */
  asked: { before: { first: number; last: number } | undefined } | null;
}

const CORRECTION = ["change", "correct", "wrong", "fix", "update", "mistake", "actually", "earlier", "go back", "incorrect"];
const MORE = ["another", "also", "second", "too", "as well", "one more", "add"];
const FAILURES_BEFORE_OFFER = 2;
const FAILURES_BEFORE_SCREEN = 4;
const MISSING_PARTS_ALLOWED = 2;
const MAX_CHAIN = 4;

/**
 * One voice (or text) conversation about one saved application.
 *
 * The form engine's plan decides what is asked. This class keeps only what
 * belongs to the conversation: what was asked, which read-back was heard, and
 * which user turn followed. All of that lives in memory and dies with the
 * session, so an earlier call can never confirm anything in a later one.
 *
 * A plain yes or no to a question or read-back is handled here directly, with
 * the same evidence rules as the tools. That saves a model round trip and
 * cannot be talked around by the model.
 */
export class ApplicationConversation {
  private ix: ViewIndex;
  private focusKey: string | null = null;
  private personId: string | null = null;
  private readonly onScreen = new Set<string>();
  /** Step ID -> user turn after which it was first and last asked. */
  private readonly asked = new Map<string, { first: number; last: number }>();
  private readonly readBacks = new Map<string, ReadBackRecord>();
  private readonly replies = new Map<string, ReplyRecord>();
  private readonly outputs = new Map<string, { fingerprint: string; outcome: ToolOutcome }>();
  private amount: { key: string; amount: number; basisAskedAt: number | null } | null = null;
  private readonly failures = new Map<string, number>();
  private readonly missingParts = new Map<string, number>();
  private notes: string[] = [];
  private instead: string | null = null;
  private asksBasis = false;
  /** See ContextInput. */
  private lead: string | null = null;
  private purpose: string | null = null;
  private uncertain: string | null = null;
  private chain = 0;
  private opened = false;
  private draft: { context: VoiceContext; asksBasis: boolean } | null = null;
  private readonly clock: () => number;

  private constructor(private readonly deps: ConversationDeps, view: ApplicationView) {
    this.ix = indexView(view);
    this.clock = deps.clock ?? (() => performance.now());
  }
  static async open(deps: ConversationDeps): Promise<ApplicationConversation> {
    return new ApplicationConversation(deps, await deps.port.load());
  }

  get revision(): number {
    return this.ix.view.revision;
  }
  get step(): Step {
    return currentStep(this.ix, { focusKey: this.focusKey, reopened: this.reopened, personId: this.personId, onScreen: this.onScreen });
  }

  // -------------------------------------------------------------------------
  // Keeping up with the saved application

  private adopt(view: ApplicationView, elsewhere: boolean) {
    const before = new Map(this.ix.view.sections.map((s) => [s.sectionId, s.applicability]));
    const changed = view.revision !== this.ix.view.revision;
    this.ix = indexView(view);
    if (!changed) return;
    for (const s of view.sections) {
      if (before.get(s.sectionId) === s.applicability) continue;
      this.deps.record({ kind: "applicability_changed", code: s.sectionId, status: s.applicability });
      if (s.applicability === "applicable" && !["implemented", "informational"].includes(s.implementation)) this.notes.push(`Because of this answer, "${s.title}" is also needed. Tell the user it can't be filled in by voice and will be listed on the review page, then continue.`);
      else if (s.applicability === "applicable" && s.isAppendix) this.notes.push(`"${s.title}": the printed form needs extra pages for this. Nothing else to do now.`);
    }
    if (elsewhere) {
      // What was read back belongs to an older state: it has to be read again.
      this.readBacks.clear();
      this.deps.record({ kind: "application_changed", version: view.revision });
      this.notes.push("The application was just changed on screen. Use only the values in this context; say briefly that you see the change.");
    }
  }

  /** Looks for a change made on screen. Also the moment an ended permission is noticed. */
  async refresh(): Promise<boolean> {
    if (this.uncertain !== null) await this.settle();
    const started = this.clock();
    if ((await this.deps.port.revision()) === this.revision) return false;
    const view = await this.deps.port.load();
    this.adopt(view, true);
    this.deps.record({ kind: "command", code: "load", status: "ok", durationMs: Math.round(this.clock() - started) });
    return true;
  }

  /** Finds out whether an unclear command was applied. Throws if that is still not possible. */
  private async settle(): Promise<CommandStatus> {
    const id = this.uncertain!;
    const r = await this.deps.port.reconcile(id);
    this.uncertain = null;
    this.deps.record({ kind: "outcome_unclear", status: r.command.applied ? "was_applied" : "was_not_applied", version: r.view.revision });
    this.adopt(r.view, false);
    return r.command;
  }

  /** Runs one command. Never repeats one whose outcome is unclear before asking what happened. */
  private async run(command: ApplicationCommand, action: string, turnId: string): Promise<ExecuteResult | { ok: false; code: "NOT_SAVED" | "UNCLEAR" }> {
    if (this.uncertain !== null) {
      try {
        await this.settle();
      } catch (e) {
        if (e instanceof AccessEndedError) throw e;
        return { ok: false, code: "UNCLEAR" };
      }
    }
    const commandId = this.deps.commandId(action);
    const started = this.clock();
    let r: ExecuteResult;
    try {
      r = await this.deps.port.execute(command, { commandId, expectedRevision: this.revision, turnId });
    } catch (e) {
      if (e instanceof AccessEndedError) throw e;
      this.uncertain = commandId;
      this.deps.record({ kind: "outcome_unclear", status: "unknown", code: command.type });
      try {
        const done = await this.settle();
        if (!done.applied) return { ok: false, code: "NOT_SAVED" };
        const { candidateId, recordId } = done;
        return { ok: true, view: this.ix.view, replayed: true, ...(candidateId ? { candidateId } : {}), ...(recordId ? { recordId } : {}) };
      } catch (again) {
        if (again instanceof AccessEndedError) throw again;
        return { ok: false, code: "UNCLEAR" };
      }
    }
    const at = "address" in command ? command.address : null;
    this.deps.record({
      kind: "command", code: r.ok ? command.type : r.code, status: r.ok ? "saved" : "refused", version: r.view.revision, durationMs: Math.round(this.clock() - started),
      ...(at ? { fieldId: at.fieldId, ...(at.recordId ? { recordId: at.recordId } : {}) } : {}),
    });
    this.adopt(r.view, !r.ok && r.code === "STALE_REVISION");
    return r;
  }

  // -------------------------------------------------------------------------
  // Building the next reply

  /** Turns that can answer the current step: everything said since it was first asked. */
  private replyTurns(step: Step, turns: readonly UtteranceTurn[]): UtteranceTurn[] {
    const first = this.asked.get(step.id)?.first;
    return first === undefined ? turns.slice(-1) : turns.filter((t) => t.userTurnSeq > first);
  }
  private groundingInput(f: FieldView, step: Step, turns: readonly UtteranceTurn[]): Omit<GroundingInput, "value"> {
    const last = turns.at(-1)?.userTurnSeq ?? -1;
    const askedAt = this.asked.get(step.id)?.last;
    const partial = this.amount?.key === f.key ? this.amount : null;
    return {
      field: f, turns: this.replyTurns(step, turns), allTurns: turns,
      asked: step.kind === "answer" && step.field.key === f.key && askedAt !== undefined && last > askedAt,
      amount: partial?.amount ?? null, basisAsked: partial !== null && partial.basisAskedAt !== null && last > partial.basisAskedAt,
      people: this.ix.people, speakerIsPrimary: this.ix.view.speakerIsPrimary, phrases: this.deps.phrases[f.address.fieldId] ?? {},
    };
  }

  private toolsFor(step: Step, said: string): ApplicationToolName[] {
    const correcting = this.wantsCorrection(said);
    const base: ApplicationToolName[] = ["get_current_question", "get_application_summary", ...(correcting ? (["correct_answer"] as const) : []), ...(this.ix.people.length > 1 ? (["select_record"] as const) : [])];
    switch (step.kind) {
      case "answer": return ["propose_answer", "defer_question", ...base, ...(this.mentionsMore(said) ? (["add_record"] as const) : [])];
      case "confirm": return ["confirm_answer", "propose_answer", "defer_question", ...base];
      case "review": return ["reaffirm_answer", "propose_answer", "defer_question", ...base];
      case "add": return ["add_record", "defer_question", ...base];
      case "more": return ["add_record", "complete_collection", "defer_question", ...base];
      case "done": return [...base, ...(this.mentionsMore(said) ? (["add_record"] as const) : [])];
    }
  }
  private wantsCorrection(said: string) {
    const w = ` ${normalizeWords(said).join(" ")} `;
    return CORRECTION.some((c) => w.includes(` ${c} `));
  }
  private mentionsMore(said: string) {
    const w = ` ${normalizeWords(said).join(" ")} `;
    return MORE.some((c) => w.includes(` ${c} `));
  }

  private compose(o: { said: string; acts: boolean; tools?: readonly ApplicationToolName[]; opening?: "new" | "resume" | null; /** Say the question or read-back even if it was already heard. */ again?: boolean }): VoiceContext {
    const step = this.step;
    const id = step.kind === "confirm" ? step.candidateId : step.kind === "review" ? `review:${step.field.key}` : null;
    const rb = id === null ? undefined : this.readBacks.get(id);
    const started = this.clock();
    const context = buildContext({
      ix: this.ix, registry: this.deps.registry, step, readBackState: !o.again && rb?.deliveredAtTurn != null && rb.revision === this.revision ? "delivered" : "needed",
      notes: this.notes, instead: this.instead, lead: this.lead, purpose: this.purpose, tools: o.tools ?? this.toolsFor(step, o.said), onScreen: this.onScreen, correcting: this.wantsCorrection(o.said) ? o.said : null, opening: o.opening ?? null, acts: o.acts,
    });
    if (this.saveTrouble) context.expects = null;
    this.saveTrouble = false;
    this.draft = { context, asksBasis: this.asksBasis };
    this.notes = [];
    this.instead = null;
    this.lead = null;
    this.purpose = null;
    this.asksBasis = false;
    this.deps.record({ kind: "context_built", durationMs: Math.round((this.clock() - started) * 100) / 100, code: step.kind, version: this.revision, status: `tools:${context.stats.tools} facts:${context.stats.facts} chars:${context.stats.characters}`, ...("field" in step ? { fieldId: step.field.address.fieldId, ...(step.field.address.recordId ? { recordId: step.field.address.recordId } : {}) } : {}) });
    return context;
  }
  private reply(context: VoiceContext, toolChoice: Reply["toolChoice"], forget = false): Reply {
    return { instructions: context.instructions, tools: toolChoice === "none" ? [] : context.tools, toolChoice, forget, forced: typeof toolChoice === "object", standalone: toolChoice === "none" && context.exact };
  }

  async greeting(): Promise<Reply> {
    const opening = this.ix.view.progress.confirmed > 0 || this.ix.view.revision > 0 ? "resume" : "new";
    this.opened = true;
    return this.reply(this.compose({ said: "", acts: false, opening }), "none");
  }

  /** Says the current question or read-back again, changing nothing. `lead`: what is said in front of it. */
  async repeat(lead: string): Promise<Reply> {
    const changed = await this.refresh();
    if (!changed) this.notes = [];
    this.instead = null;
    this.lead = changed ? null : lead;
    return this.reply(this.compose({ said: "", acts: false, again: true }), "none");
  }
  /** The user asked on the page to hear the question again, after it could not be said. */
  retry() {
    this.recovered = null;
    this.undelivered = false;
    this.again = true;
  }

  /** After tool results, or after a change on screen. */
  async continue(turns: readonly UtteranceTurn[]): Promise<Reply> {
    await this.refresh();
    const said = turns.at(-1)?.transcript ?? "";
    if (this.again) {
      // The last reply left out what it had to say. Nothing new happened, so nothing is acknowledged again.
      this.again = false;
      this.lastAdded = false;
      return this.reply(this.compose({ said: "", acts: false, again: true }), "none");
    }
    // Several people or entries can be named in one sentence.
    const mayAdd = this.lastAdded && this.chain < MAX_CHAIN && this.namesAnother(said);
    this.lastAdded = false;
    if (mayAdd) this.notes.push("If the user named another person or entry in the same reply that is not listed yet, call add_record for it now, before saying anything.");
    const context = this.compose({ said, acts: mayAdd, ...(mayAdd ? { tools: ["add_record"] as const } : {}) });
    return this.reply(context, mayAdd ? "auto" : "none");
  }
  private lastAdded = false;
  private addedInTurn = false;
  /** More relationship words in the reply than people with that relationship: somebody is not listed yet. */
  private namesAnother(said: string): boolean {
    const w = normalizeWords(said);
    const known = this.ix.people.flatMap((p) => normalizeWords(`${p.name ?? ""} ${p.relationship ?? ""}`));
    return ["husband", "wife", "son", "daughter", "partner", "mother", "father", "brother", "sister", "child"].some((r) => w.filter((x) => x === r || x === `${r}s`).length > 0 && !known.includes(r) && !this.pendingRelations().includes(r));
  }
  private pendingRelations(): string[] {
    return [...this.ix.fields.values()].flatMap((f) => (f.pending && f.address.fieldId === this.ix.view.relationshipFieldId ? normalizeWords(f.pending.display) : []));
  }

  /** One accepted user turn. */
  async respond(turns: readonly UtteranceTurn[]): Promise<Reply> {
    this.chain = 0;
    this.addedInTurn = false;
    this.recovered = null;
    this.undelivered = false;
    this.mustRepeat = false;
    this.missing = null;
    this.again = false;
    const last = turns.at(-1);
    const said = last?.transcript ?? "";
    const changed = await this.refresh();
    const step = this.step;

    const digits = readDigits(said);
    const takesDigits = "field" in step && ["phone", "address", "money", "date"].includes(step.field.dataType);
    if (digits.length === 9 && !takesDigits) {
      this.deps.record({ kind: "sensitive_number_ignored" });
      this.lead = "ID numbers are never taken by voice, so nothing was recorded. They are written on the form by hand.";
      return this.reply(this.compose({ said: "", acts: false, again: true }), "none", true);
    }
    // The answer was given while looking at, or hearing about, an older state.
    if (changed) return this.reply(this.compose({ said: "", acts: false }), "none");
    // "What's the next question?", "Ask me again.": the plan has the answer. Nothing is skipped or recorded.
    if (last && asksToHearQuestion(said)) {
      this.lead = "Sure.";
      this.deps.record({ kind: "question", status: "asked_for" });
      return this.reply(this.compose({ said: "", acts: false, again: true }), "none");
    }
    if (last && (await this.actOnPlainReply(step, turns, last))) return this.reply(this.compose({ said: "", acts: false }), "none");

    if (step.kind === "answer" && this.amount?.key === step.field.key) this.notes.push(`The user already said the amount is ${this.amount.amount}. Only whether it is before taxes is missing.`);
    const context = this.compose({ said, acts: true });
    // "Change my pay at Sample Bakery" is about an earlier answer, whatever is being asked now.
    if (this.wantsOther(said, step) && correctable(this.ix, said, 1).length > 0) return this.reply(context, { type: "function", name: "correct_answer" });
    // "Who should be listed first?" - "Robert.": a name is the answer, so it must become the entry.
    if (step.kind === "add" && step.group.isPeople && step.yesAdds === null && !last?.quality?.uncertain && resolveNameEvidence([{ userTurnSeq: last?.userTurnSeq ?? 0, transcript: said, logprobs: last?.logprobs ?? null }], { about: "other" }).status === "resolved") return this.reply(context, { type: "function", name: "add_record" });
    // Somebody or something to list was named: the reply must be the tool call.
    if ((step.kind === "add" || step.kind === "more") && readYesNo(said) !== "no" && !readPostpone(said).later && this.namesEntry(step, said)) return this.reply(context, { type: "function", name: "add_record" });
    if ("field" in step && soundsLikeAnswer(this.groundingInput(step.field, step, turns)) && !this.wantsOther(said, step)) return this.reply(context, { type: "function", name: "propose_answer" });
    return this.reply(context, "auto");
  }
  private namesEntry(step: Extract<Step, { kind: "add" | "more" }>, said: string): boolean {
    if (step.group.isPeople) return this.namesAnother(said);
    return step.group.needsPerson && this.wantsToAdd(step, said) && readPeople(said, this.ix.people, this.ix.view.speakerIsPrimary).ids.length === 1;
  }
  /** A yes, "another", or a short reply to "who is it for?". A longer sentence about something else is not a request to add. */
  private wantsToAdd(step: Extract<Step, { kind: "add" | "more" }>, said: string): boolean {
    return readYesNo(said) === "yes" || this.mentionsMore(said) || (step.kind === "add" && normalizeWords(said).length <= 6 && !this.wantsCorrection(said));
  }
  /** "Change Daniel's pay" is not an answer to the current question. */
  private wantsOther(said: string, step: Step): boolean {
    const w = normalizeWords(said);
    if (["change", "fix", "update", "correct"].some((x) => w.includes(x)) && !readPostpone(said).later) return step.kind !== "confirm" && step.kind !== "review";
    return !("field" in step) && w.includes("wrong");
  }

  // -------------------------------------------------------------------------
  // Plain yes / no

  /** Returns true if the turn was completely handled. */
  private async actOnPlainReply(step: Step, turns: readonly UtteranceTurn[], last: UtteranceTurn): Promise<boolean> {
    const turnId = `turn_${last.userTurnSeq}`;
    if (step.kind === "confirm" || step.kind === "review") {
      const verdict = this.confirmationVerdict(step, turns);
      // A yes or no to something that was not read back completely: nothing to act on, read it now.
      if ((verdict.code === "NOT_READ_BACK" || verdict.code === "APPLICATION_CHANGED") && readPlainYesNo(last.transcript ?? "") !== "unclear") {
        // The value is not getting across: after a few tries leave it for the screen instead of asking forever.
        if (verdict.code === "NOT_READ_BACK" && this.asked.has(step.id)) this.countFailure(step.field);
        return true;
      }
      if (verdict.code === "AFFIRMED") {
        await this.commitConfirmation(step, turnId, `reply:${last.userTurnSeq}`);
        return true;
      }
      // Not even a no is acted on if the words are doubtful: the value stays and is read again.
      if (verdict.code === "DENIED" && last.quality?.uncertain) {
        this.deps.record({ kind: "uncertain_speech_ignored" });
        this.readBacks.delete(step.kind === "confirm" ? step.candidateId : `review:${step.field.key}`);
        this.lead = UNCLEAR_LEAD;
        return true;
      }
      // "You do not want coverage, is that right?" - "No, I don't." agrees with the sentence but is not a yes.
      if (verdict.code === "DENIED" && step.field.dataType === "boolean" && (step.kind === "confirm" ? step.display : step.previous) === "No" && readPlainYesNo(last.transcript ?? "") === "no") {
        this.readBacks.delete(step.kind === "confirm" ? step.candidateId : `review:${step.field.key}`);
        this.notes.push('It is not clear whether the user agrees. Ask them to say "yes" if the sentence is right.');
        this.lead = "Please say yes if this is right.";
        return true;
      }
      if (verdict.code === "DENIED" && !soundsLikeAnswer(this.groundingInput(step.field, step, turns))) {
        if (step.kind === "confirm") await this.run({ type: "reject", address: step.field.address }, `reply:${last.userTurnSeq}:reject`, turnId);
        this.focusKey = step.field.key;
        this.notes.push(`The user said "${speakable(step.field, step.kind === "confirm" ? step.display : step.previous)}" is not right. Nothing was confirmed.`);
        const n = this.countFailure(step.field);
        if (n < FAILURES_BEFORE_SCREEN) {
          this.purpose = "The user said the value is not right, so ask what the right answer is.";
          this.lead = `Sorry about that.${n >= FAILURES_BEFORE_OFFER ? OFFER : ""}`;
        }
        return true;
      }
      return false;
    }
    const plain = readPlainYesNo(last.transcript ?? "");
    const askedAt = this.asked.get(step.id)?.last;
    // "Skip that", "I don't know", "I don't have one", "I'd rather not say".
    if (askedAt !== undefined && last.userTurnSeq > askedAt && !last.quality?.uncertain && (await this.actOnPostpone(step, turns, last, turnId))) return true;
    if (step.kind === "answer" && readPayBasis(last.transcript ?? "") !== null && readAmounts(last.transcript ?? "").length === 0 && !last.quality?.uncertain) {
      const g = this.groundingInput(step.field, step, turns);
      if (g.basisAsked) {
        await this.propose(step.field, step, { amount: String(g.amount) }, turns, `reply:${last.userTurnSeq}`, turnId);
        return true;
      }
    }
    if (plain === "unclear" || askedAt === undefined || last.userTurnSeq <= askedAt || last.quality?.uncertain) return false;

    if (step.kind === "answer") {
      const f = step.field;
      const g = this.groundingInput(f, step, turns);
      if (f.dataType === "boolean" || g.basisAsked || (plain === "no" && f.dataType === "multi_select" && f.input.exclusive.length > 0)) {
        await this.propose(f, step, f.dataType === "boolean" ? plain : g.basisAsked ? { amount: String(g.amount) } : [f.input.exclusive[0]!], turns, `reply:${last.userTurnSeq}`, turnId);
        return true;
      }
      if (plain === "no" && !f.required && ["text", "person_name", "phone", "email", "multi_select"].includes(f.dataType)) {
        await this.setAside(f, "declined", `reply:${last.userTurnSeq}`, turnId);
        return true;
      }
      return false;
    }
    if (step.kind === "add" && plain === "yes" && step.yesAdds) {
      await this.addRecord(step.group.groupId, step.yesAdds, `reply:${last.userTurnSeq}`, turnId);
      return true;
    }
    if (step.kind === "more" && plain === "no") {
      await this.finishList(step.group.groupId, `reply:${last.userTurnSeq}`, turnId);
      return true;
    }
    return false;
  }

  private async actOnPostpone(step: Step, turns: readonly UtteranceTurn[], last: UtteranceTurn, turnId: string): Promise<boolean> {
    const p = readPostpone(last.transcript ?? "");
    if (!p.later && !p.blank) return false;
    const action = `reply:${last.userTurnSeq}`;
    if (step.kind === "add" || step.kind === "more") {
      if (!p.later) return false;
      await this.postponeList(step.group.groupId, action, turnId);
      return true;
    }
    if (step.kind !== "answer" || soundsLikeAnswer(this.groundingInput(step.field, step, turns)) || this.wantsCorrection(last.transcript ?? "")) return false;
    // "None" is an answer where the form offers it.
    if (!p.later && step.field.input.exclusive.length > 0) return false;
    await this.setAside(step.field, p.blank && !step.field.required ? "declined" : "deferred", action, turnId);
    return true;
  }
  private async postponeList(groupId: string, action: string, turnId: string) {
    const r = await this.run({ type: "set_collection", groupId, status: "deferred" }, `${action}:later`, turnId);
    if (r.ok) this.notes.unshift("Skipped for now. The list stays open.");
    else this.reportRefusal(r.code);
    return r;
  }

  /**
   * The only place that decides whether the user confirmed something. All of
   * this must hold: the value is the current candidate; it was read back in
   * this session, completely, at this revision; and everything the user said
   * after that is a clear yes.
   */
  private confirmationVerdict(step: Extract<Step, { kind: "confirm" | "review" }>, turns: readonly UtteranceTurn[]): { code: "AFFIRMED" | "DENIED" | "UNCERTAIN" | "NOT_READ_BACK" | "APPLICATION_CHANGED"; reason: string } {
    const id = step.kind === "confirm" ? step.candidateId : `review:${step.field.key}`;
    const rb = this.readBacks.get(id);
    const decide = (code: "AFFIRMED" | "DENIED" | "UNCERTAIN" | "NOT_READ_BACK" | "APPLICATION_CHANGED", reason: string) => {
      this.deps.record({ kind: "confirmation", code, reason, version: this.revision, fieldId: step.field.address.fieldId, ...(step.field.address.recordId ? { recordId: step.field.address.recordId } : {}) });
      return { code, reason };
    };
    if (!rb || rb.key !== step.field.key || rb.deliveredAtTurn === null) return decide("NOT_READ_BACK", rb ? "not_delivered" : "never_read_back");
    if (rb.revision !== this.revision) return decide("APPLICATION_CHANGED", "revision");
    const display = step.kind === "confirm" ? step.display : step.previous;
    const d = evaluateEvidence({ kind: "utterances", turns: [...turns] }, rb.deliveredAtTurn, step.field.dataType === "boolean" ? undefined : speakable(step.field, display));
    // "Yes, I do" to "You do want coverage, is that right?" is a yes; the general rule only knows "yes, that's right".
    const after = turns.filter((t) => t.userTurnSeq > rb.deliveredAtTurn!);
    if (d.verdict === "uncertain" && d.reason === "extra_content" && step.field.dataType === "boolean" && display === "Yes" && after.every((t) => !t.quality?.uncertain) && readPlainYesNo(after.map((t) => t.transcript).join(" ")) === "yes") return decide("AFFIRMED", "affirmative_statement");
    return decide(d.verdict === "affirmative" ? "AFFIRMED" : d.verdict === "negative" ? "DENIED" : "UNCERTAIN", d.reason);
  }

  private async commitConfirmation(step: Extract<Step, { kind: "confirm" | "review" }>, turnId: string, action: string) {
    const f = step.field;
    const r = await this.run(step.kind === "confirm" ? { type: "confirm", address: f.address, candidateId: step.candidateId } : { type: "reaffirm", address: f.address }, `${action}:confirm`, turnId);
    if (r.ok) {
      if (this.focusKey === f.key) this.focusKey = null;
      if (this.reopened === f.key) this.reopened = null;
      this.failures.delete(f.key);
      this.notes.unshift(`CONFIRMED and saved: ${speakable(f, step.kind === "confirm" ? step.display : step.previous)}.`);
    } else this.reportRefusal(r.code);
    return r;
  }

  // -------------------------------------------------------------------------
  // Changes

  private reportRefusal(code: string) {
    this.saveTrouble = code === "UNCLEAR";
    if (code === "UNCLEAR") this.instead = "Saving is not working right now, and it is not known whether the last answer was saved. Say that you are having trouble saving, that you will check, and ask the user to wait a moment or continue on screen. Do not say anything was saved.";
    else if (code === "NOT_SAVED") this.instead = "The last answer could NOT be saved. Say so, and ask the user to say it again.";
    else if (code === "STALE_REVISION") this.notes.push("Nothing was recorded, because the application had just changed.");
    else this.notes.push(`Nothing was recorded (${code}).`);
  }

  /** The only reply that may end without a question: it is not known whether the last answer was saved. */
  private saveTrouble = false;

  private async propose(f: FieldView, step: Step, value: unknown, turns: readonly UtteranceTurn[], action: string, turnId: string): Promise<ToolOutcome> {
    const other = this.aboutSomebodyElse(f, turns.at(-1)?.transcript ?? "");
    const g = other ? ({ ok: false, code: "WRONG_PERSON", ask: `The user spoke about somebody else. Say that this question is about ${other}, and ask it again.` } as const) : ground({ ...this.groundingInput(f, step, turns), value });
    this.deps.record({ kind: "grounding", code: g.ok ? "GROUNDED" : g.code, status: f.dataType, fieldId: f.address.fieldId, ...(f.address.recordId ? { recordId: f.address.recordId } : {}) });
    if (!g.ok) {
      if ("amount" in g && g.amount !== undefined) {
        this.amount = { key: f.key, amount: g.amount, basisAskedAt: null };
        this.asksBasis = true;
      }
      if (g.code === "NET_PAY") this.amount = null;
      // The user does not want to answer now: do that, instead of sending the model back to find another tool.
      if (g.code === "USER_POSTPONED") return this.setAside(f, readPostpone(turns.at(-1)?.transcript ?? "").blank && !f.required ? "declined" : "deferred", action, turnId);
      return this.askAgain(f, g.code, g.ask);
    }
    const r = await this.run({ type: "propose", address: f.address, raw: g.raw }, `${action}:propose`, turnId);
    if (!r.ok) {
      if (r.code === "UNCLEAR" || r.code === "NOT_SAVED" || r.code === "STALE_REVISION") this.reportRefusal(r.code);
      else if ("needsClarification" in r && r.needsClarification && isClarificationReason(r.code) && f.confirmed === null && f.previous === null) await this.run({ type: "clarify", address: f.address, reason: r.code }, `${action}:clarify`, turnId);
      return r.code === "UNCLEAR" || r.code === "NOT_SAVED" || r.code === "STALE_REVISION" ? this.refused(r.code, "Follow the new context.") : this.askAgain(f, r.code, REFUSED[r.code] ?? "Say the answer can't be used as it is and ask the question again.");
    }
    this.amount = null;
    this.focusKey = f.key;
    const now = this.ix.fields.get(f.key)!;
    return { ok: true, code: null, replayed: r.replayed, output: { ok: true, status: "pending, not confirmed", question: f.key, about: this.ix.personOf(now)?.label ?? null, candidate_id: r.candidateId, value: now.pending?.display, revision: this.revision, next: now.pending ? `Read it back: "${this.readBackOf(now, now.pending.display).sentence}"` : "Follow the new context." } };
  }

  /** "Daniel's is July 2nd" while the question is about Lucia. Returns who the question is about. */
  private aboutSomebodyElse(f: FieldView, said: string): string | null {
    const owner = this.ix.personOf(f);
    // A helper, staff member or representative answering about themselves: "I was born in 1960", "my number is ...".
    const asked = this.deps.registry.field(f.address.fieldId)!.question;
    if (!f.aboutSpeaker && asked.self !== undefined && asked.default.includes("{name}") && f.dataType !== "person_name" && ownAnswer(said)) return owner ? owner.label : "the contact person";
    if (!owner || ["person_name", "text", "record_refs"].includes(f.dataType)) return null;
    const is = (label: string) => new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:['’]s\\b| (?:is|was|does|doesn['’]?t|has|wants|earns|makes|gets|were|isn['’]?t)\\b)`, "i").test(said);
    const named = this.ix.people.filter((p) => p.name !== null && is(p.name));
    if (named.length === 0 || named.some((p) => p.recordId === owner.recordId || p.name === owner.name)) return null;
    return f.aboutSpeaker ? "the user themselves" : owner.label;
  }

  private refused(code: string, message: string): ToolOutcome {
    return { ok: false, code, replayed: false, output: { ok: false, code, message, revision: this.revision } };
  }
  /** Nothing was recorded: ask for exactly what is missing, and offer the screen when it keeps failing. */
  private askAgain(f: FieldView, code: string, ask: string): ToolOutcome {
    // Asking for a missing part is normal, up to a point.
    const part = ["BASIS_MISSING", "PART_MISSING", "DATE_INCOMPLETE"].includes(code);
    const parts = (this.missingParts.get(f.key) ?? 0) + (part ? 1 : 0);
    this.missingParts.set(f.key, parts);
    const counted = !part || parts > MISSING_PARTS_ALLOWED;
    const n = counted ? this.countFailure(f) : 0;
    const lead = LEADS[code];
    if (n < FAILURES_BEFORE_SCREEN && lead !== undefined && f.key === ("field" in this.step ? this.step.field.key : null) && this.step.kind === "answer") {
      this.purpose = `Nothing was recorded. ${ask}`;
      this.lead = `${lead}${n >= FAILURES_BEFORE_OFFER ? `${OFFER}` : ""}`.trim();
    } else if (n < FAILURES_BEFORE_SCREEN) this.instead = `${ask}${n >= FAILURES_BEFORE_OFFER ? " This did not work before, so also offer to type it on screen or to skip it for now." : ""} Nothing was recorded: do not say it was.`;
    return this.refused(code, ask);
  }

  /** One more try that did not work, including a read-back the user said no to. Too many: leave it for the screen and go on. */
  private countFailure(f: FieldView): number {
    const n = (this.failures.get(f.key) ?? 0) + 1;
    this.failures.set(f.key, n);
    if (n >= FAILURES_BEFORE_SCREEN) {
      this.onScreen.add(f.key);
      this.focusKey = null;
      this.notes.push(`"${f.question}" could not be understood after several tries. Say kindly that it can be answered on screen at any time, then go on.`);
    }
    return n;
  }

  private async setAside(f: FieldView, as: "deferred" | "declined", action: string, turnId: string): Promise<ToolOutcome> {
    if (f.confirmed !== null) {
      this.focusKey = null;
      this.reopened = null;
      if (f.pending) await this.run({ type: "reject", address: f.address }, `${action}:reject`, turnId);
      this.notes.push("The confirmed answer stays as it was.");
      return { ok: true, code: null, replayed: false, output: { ok: true, status: "kept the confirmed answer", revision: this.revision } };
    }
    const r = await this.run({ type: "set_aside", address: f.address, as }, `${action}:set_aside`, turnId);
    if (!r.ok) {
      this.reportRefusal(r.code);
      return this.refused(r.code, "Follow the new context.");
    }
    this.focusKey = null;
    this.notes.unshift(as === "deferred" ? "Skipped for now. The question stays open and can be answered later." : "Left blank, as the user wished.");
    return { ok: true, code: null, replayed: r.replayed, output: { ok: true, status: as, revision: this.revision } };
  }

  private async finishList(groupId: string, action: string, turnId: string): Promise<ToolOutcome> {
    const label = this.ix.groups.get(groupId)!.label;
    const r = await this.run({ type: "set_collection", groupId, status: "complete" }, `${action}:finish`, turnId);
    if (!r.ok) {
      this.reportRefusal(r.code);
      return this.refused(r.code, "The list can't be finished yet. Follow the new context.");
    }
    this.notes.unshift(`The list "${label}" is finished.`);
    return { ok: true, code: null, replayed: r.replayed, output: { ok: true, status: "list finished", revision: this.revision } };
  }

  private async addRecord(groupId: string, o: { parentId: string | null; tag: string | null }, action: string, turnId: string): Promise<{ recordId: string } | { code: string }> {
    const r = await this.run({ type: "add_record", groupId, ...(o.parentId ? { parentId: o.parentId } : {}), ...(o.tag ? { tag: o.tag } : {}) }, `${action}:add`, turnId);
    if (!r.ok) {
      this.reportRefusal(r.code);
      return { code: r.code };
    }
    const g = this.ix.groups.get(groupId)!;
    const added = g.records.find((x) => x.recordId === r.recordId);
    // Several people in one sentence: start with the first one named.
    if (g.isPeople && !this.addedInTurn) this.personId = r.recordId!;
    this.addedInTurn = true;
    this.focusKey = null;
    this.notes.unshift(g.isPeople ? "A new household member was added." : `Added ${g.itemLabel}${added && g.needsPerson ? ` for ${added.label}` : ""}.`);
    return { recordId: r.recordId! };
  }

  // -------------------------------------------------------------------------
  // Tools

  async execute(call: ToolCall): Promise<ToolOutcome> {
    const fingerprint = `${call.name}\n${typeof call.rawArguments === "string" ? call.rawArguments : JSON.stringify(call.rawArguments)}`;
    const earlier = this.outputs.get(call.callId);
    if (earlier) return earlier.fingerprint === fingerprint ? { ...earlier.outcome, replayed: true } : this.refused("CALL_ID_REUSED", "This call was already used for something else. Nothing was done.");
    const outcome = await this.perform(call);
    this.outputs.set(call.callId, { fingerprint, outcome });
    if (this.outputs.size > 100) this.outputs.delete(this.outputs.keys().next().value as string);
    return outcome;
  }

  private async perform(call: ToolCall): Promise<ToolOutcome> {
    if (!isApplicationTool(call.name)) return this.refused("UNKNOWN_TOOL", "That is not possible here. Removing entries, signing and sending are done on screen or by hand.");
    let raw = call.rawArguments;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw || "{}");
      } catch {
        return this.refused("INVALID_ARGUMENTS", "The arguments were not readable. Nothing was done.");
      }
    }
    const parsed = APPLICATION_TOOLS[call.name].input.safeParse(raw);
    if (!parsed.success) return this.refused("INVALID_ARGUMENTS", "The arguments did not fit. Nothing was done.");
    if (call.stale) return this.refused("STALE_TURN", "The user said something newer. Nothing was done; respond to their latest words.");
    this.chain++;
    const context = this.revision;
    if (await this.refresh()) return this.refused("APPLICATION_CHANGED", `The application changed (revision ${context} to ${this.revision}). Nothing was done. Follow the new context.`);

    const last = call.turns.at(-1);
    const turnId = `turn_${last?.userTurnSeq ?? 0}`;
    const step = this.step;
    const args = parsed.data as Record<string, unknown>;
    if (last?.quality?.uncertain && this.needsClearWords(call.name, args, last)) {
      this.deps.record({ kind: "uncertain_speech_ignored", code: call.name });
      this.lead = UNCLEAR_LEAD;
      return this.refused("TRANSCRIPT_UNCERTAIN", "It is not sure what the user said. Nothing was changed. Follow the new context.");
    }
    switch (call.name) {
      case "get_current_question": return { ok: true, code: null, replayed: false, output: this.describeStep(step) };
      case "get_application_summary": {
        const p = this.ix.view.progress;
        this.notes.push(`The user asked how far they are. Tell the user: ${p.confirmed} of ${p.required} known required questions are confirmed and saved, and the application is not finished.`);
        return { ok: true, code: null, replayed: false, output: this.summary() };
      }
      case "propose_answer":
        if (!("field" in step)) return this.refused("NO_QUESTION", "There is no question to answer now. Follow the context.");
        return this.propose(step.field, step, this.namesToIds(step.field, args.value), call.turns, call.callId, turnId);
      case "correct_answer": return this.correct(args.question as string, args.value, call, turnId);
      case "confirm_answer": return this.confirmByTool(step, args.candidate_id as string, call, turnId);
      case "reaffirm_answer":
        if (step.kind !== "review" || step.field.key !== args.question) return this.refused("NOT_UNDER_REVIEW", "That answer does not need to be checked now.");
        return this.confirmByTool(step, null, call, turnId);
      case "defer_question": return this.defer(step, args.as as "later" | "blank" | "does_not_apply", call, turnId);
      case "complete_collection": {
        if (step.kind !== "more" || step.group.groupId !== args.list) return this.refused("NOT_ASKED_YET", "Ask first whether there is anything more to add.");
        const askedAt = this.asked.get(step.id)?.last;
        if (askedAt === undefined || !last || last.userTurnSeq <= askedAt || readYesNo(last.transcript ?? "") !== "no") return this.refused("NOT_WHAT_WAS_SAID", "The user did not clearly say there is nothing more. Ask again.");
        return this.finishList(step.group.groupId, call.callId, turnId);
      }
      case "add_record": return this.addByTool(step, args as { list: string; person?: string; name?: string; relationship?: string }, call, turnId);
      case "select_record": {
        const heard = readPeople(last?.transcript ?? "", this.ix.people, this.ix.view.speakerIsPrimary);
        if (heard.ambiguous || heard.ids.length !== 1) return this.refused("PERSON_UNCLEAR", `Ask which person: ${this.ix.people.map((p) => p.label).join(", ")}.`);
        this.personId = heard.ids[0]!;
        this.focusKey = null;
        this.deps.record({ kind: "focus", recordId: this.personId });
        return { ok: true, code: null, replayed: false, output: { ok: true, status: "Continuing with this person. Nothing was changed.", ...this.describeStep(this.step) } };
      }
    }
  }

  /** Words the transcriber was unsure about must not move the conversation, skip, add or correct anything. */
  private needsClearWords(tool: ApplicationToolName, args: Record<string, unknown>, last: UtteranceTurn): boolean {
    if (["correct_answer", "defer_question", "complete_collection", "select_record"].includes(tool)) return true;
    if (tool !== "add_record") return false; // Answers and confirmations have their own check, word by word.
    const clear = (x: unknown) => typeof x === "string" && (valueTokenMinProb(last.logprobs, x) ?? 0) >= 0.2;
    return !clear(args.name) && !clear(args.relationship);
  }

  /** The model sees names and labels; the form stores IDs and option values. */
  private namesToIds(f: FieldView, value: unknown): unknown {
    const same = (a: string, b: unknown) => typeof b === "string" && normalizeWords(a).join(" ") === normalizeWords(b).join(" ");
    const one = (v: unknown) => (f.dataType === "record_refs" ? this.ix.people.find((p) => same(p.label, v))?.recordId : f.choices.find((c) => c.value === v || same(c.label, v))?.value) ?? v;
    if (f.dataType === "record_refs" || f.dataType === "multi_select") return (Array.isArray(value) ? value : [value]).map(one);
    return f.dataType === "enum" ? one(value) : value;
  }

  private async confirmByTool(step: Step, candidateId: string | null, call: ToolCall, turnId: string): Promise<ToolOutcome> {
    if ((step.kind !== "confirm" && step.kind !== "review") || (candidateId !== null && (step.kind !== "confirm" || step.candidateId !== candidateId))) return this.refused("NOT_THE_PENDING_VALUE", "That is not the value waiting for confirmation. Follow the context.");
    const v = this.confirmationVerdict(step, call.turns);
    if (v.code !== "AFFIRMED") {
      this.instead = v.code === "DENIED" ? `The user said it is not right. Ask what the right answer is to: "${step.field.question}"` : v.code === "UNCERTAIN" ? `It was not a clear yes. Ask: "Is ${speakable(step.field, step.kind === "confirm" ? step.display : step.previous)} right, yes or no?"` : null;
      return this.refused(`CONFIRMATION_${v.code}`, "The user's own words do not confirm this. Nothing was confirmed.");
    }
    const r = await this.commitConfirmation(step, turnId, call.callId);
    return r.ok ? { ok: true, code: null, replayed: r.replayed, output: { ok: true, status: "confirmed and saved", question: step.field.key, revision: this.revision } } : this.refused(r.code, "Nothing was confirmed. Follow the new context.");
  }

  private async correct(key: string, value: unknown, call: ToolCall, turnId: string): Promise<ToolOutcome> {
    const f = this.ix.fields.get(key);
    if (!f || f.confirmed === null) return this.refused("NOT_A_CONFIRMED_ANSWER", "That is not a confirmed answer. Use the references in the context.");
    if (voiceSupport(f) !== "voice") return this.refused("NEEDS_SCREEN", "This one can only be changed on screen.");
    const problem = this.wrongTarget(f, call.turns.at(-1)?.transcript ?? "");
    if (problem) {
      this.instead = problem;
      return this.refused("PERSON_UNCLEAR", "It is not clear which answer is meant. Nothing was changed.");
    }
    // From here on the conversation is about this answer, also if the new value was not clear yet.
    this.focusKey = key;
    this.reopened = key;
    const step: Step = { id: `answer:${key}`, kind: "answer", field: f };
    const latest = call.turns.slice(-1);
    const g = ground({ ...this.groundingInput(f, step, call.turns), turns: latest, value: this.namesToIds(f, value) });
    // The request is clear but the new value is not: ask the question again.
    if (!g.ok && ["NOT_ASKED_YET", "NOT_WHAT_WAS_SAID", "CHOICE_UNCLEAR", "ANSWER_YES_OR_NO", "USER_POSTPONED", "PERSON_UNCLEAR"].includes(g.code)) {
      this.deps.record({ kind: "focus", fieldId: f.address.fieldId, ...(f.address.recordId ? { recordId: f.address.recordId } : {}) });
      this.instead = `The user wants to change a confirmed answer (${speakable(f, f.confirmed)}). It stays until a new one is confirmed. Ask for the new answer: "${f.question}"`;
      return { ok: true, code: null, replayed: false, output: { ok: true, status: "Nothing changed yet. Ask for the new answer.", revision: this.revision } };
    }
    return this.propose(f, step, this.namesToIds(f, value), call.turns, call.callId, turnId);
  }
  /**
   * Whether the user's words fit the person and entry of this answer. Returns
   * what to ask if not. It does not matter whether the others already have a
   * confirmed answer: "change Lucia's birthday" is never about Daniel's.
   */
  private wrongTarget(f: FieldView, said: string): string | null {
    const owner = this.ix.personOf(f);
    const group = [...this.ix.groups.values()].find((g) => !g.isPeople && g.records.some((r) => r.recordId === f.address.recordId));
    const sameField = [...this.ix.fields.values()].filter((x) => x.address.fieldId === f.address.fieldId && x.key !== f.key && !["not_applicable", "undetermined"].includes(x.state));
    const named = this.mentionsEntry(f, said);
    if (group) {
      const siblings = sameField.filter((x) => this.ix.personOf(x)?.recordId === owner?.recordId);
      const options = `Ask which one is meant: ${[f, ...siblings].map((x) => this.entryName(x)).join(" or ")}.`;
      const another = group.records.filter((r) => r.recordId !== f.address.recordId).some((r) => r.fields[0] && this.mentionsEntry(r.fields[0], said));
      if (another || (siblings.length > 0 && !named)) return options;
    }
    if (!owner) return null;
    const about = this.peopleNamed(said);
    const whose = `Ask whose answer should change: ${[f, ...sameField].map((x) => this.ix.personOf(x)?.label).filter((x, n, all) => x !== undefined && all.indexOf(x) === n).join(" or ")}.`;
    if (about.unknown || (about.ids.length > 0 && !about.ids.includes(owner.recordId))) return whose;
    if (about.ids.length === 0 && !named && sameField.some((x) => this.ix.personOf(x)?.recordId !== owner.recordId)) return whose;
    return null;
  }
  /** People the words are about, including "my". `unknown`: somebody who is not listed, such as "my sister". */
  private peopleNamed(said: string): { ids: string[]; unknown: boolean } {
    const heard = readPeople(said, this.ix.people, this.ix.view.speakerIsPrimary);
    const ids = new Set(heard.ids);
    const relation = /\b(?:husband|wife|spouse|partner|son|daughter|mother|father|mom|dad|brother|sister|grandmother|grandfather|child|stepson|stepdaughter|nephew|niece)(?:['’]?s)?\b/i;
    const unknown = heard.ambiguous || (ids.size === 0 && relation.test(said));
    // "my birthday" is the speaker's own; "my daughter's birthday" is not.
    const own = /\bmy (?!(?:husband|wife|spouse|partner|son|daughter|mother|father|mom|dad|brother|sister|grand\w+|child|step\w+|nephew|niece)\b)/i.test(said);
    const primary = this.ix.people.find((p) => p.isPrimary);
    if (own && this.ix.view.speakerIsPrimary && primary && ![...ids].some((id) => id !== primary.recordId)) ids.add(primary.recordId);
    return { ids: [...ids], unknown };
  }
  private reopened: string | null = null;
  private entryName(f: FieldView): string {
    const r = [...this.ix.groups.values()].flatMap((g) => g.records).find((x) => x.recordId === f.address.recordId);
    return r?.fields.find((x) => x.confirmed && x.dataType === "text")?.confirmed ?? `number ${r?.number ?? 1}`;
  }
  private mentionsEntry(f: FieldView, said: string): boolean {
    const w = ` ${normalizeWords(said).join(" ")} `;
    const name = normalizeWords(this.entryName(f)).join(" ");
    return name !== "" && w.includes(` ${name} `);
  }

  private async defer(step: Step, as: "later" | "blank" | "does_not_apply", call: ToolCall, turnId: string): Promise<ToolOutcome> {
    const said = call.turns.at(-1)?.transcript ?? "";
    const p = readPostpone(said);
    if (step.kind === "add" || step.kind === "more") {
      if (!p.later) return this.refused("NOT_WHAT_WAS_SAID", "The user did not ask to skip this. Ask again.");
      const r = await this.postponeList(step.group.groupId, call.callId, turnId);
      return r.ok ? { ok: true, code: null, replayed: r.replayed, output: { ok: true, status: "deferred", revision: this.revision } } : this.refused(r.code, "Follow the new context.");
    }
    if (!("field" in step)) return this.refused("NO_QUESTION", "There is nothing to skip now.");
    const f = step.field;
    if (as === "does_not_apply") {
      const words = normalizeWords(said);
      const label = normalizeWords(f.notApplicableLabel ?? "").filter((x) => x.length > 3 && x !== "does" && x !== "with");
      if (f.notApplicableLabel === null || readYesNo(said) !== "no" || !label.some((x) => words.some((y) => y.startsWith(x.slice(0, 5)) || (x === "child" && ["kids", "children"].includes(y))))) return this.refused("NOT_WHAT_WAS_SAID", "The user did not clearly say that this does not apply. Ask the question again.");
      const r = await this.run({ type: "mark_not_applicable", address: f.address }, `${call.callId}:na`, turnId);
      if (!r.ok) this.reportRefusal(r.code);
      else this.notes.unshift("Marked as not applying.");
      return r.ok ? { ok: true, code: null, replayed: r.replayed, output: { ok: true, status: "does not apply", revision: this.revision } } : this.refused(r.code, "Follow the new context.");
    }
    const wantsBlank = p.blank || (!f.required && readYesNo(said) === "no");
    if (!p.later && !wantsBlank) return this.refused("NOT_WHAT_WAS_SAID", "The user did not say they want to skip this. Ask again.");
    // Only optional questions may be left blank for good.
    return this.setAside(f, as === "blank" && wantsBlank && !f.required ? "declined" : "deferred", call.callId, turnId);
  }

  private async addByTool(step: Step, a: { list: string; person?: string; name?: string; relationship?: string }, call: ToolCall, turnId: string): Promise<ToolOutcome> {
    const g = this.ix.groups.get(a.list);
    if (!g || g.applicability !== "applicable" || g.implementation !== "implemented") return this.refused("LIST_NOT_AVAILABLE", "Nothing can be added to that list now.");
    const last = call.turns.at(-1);
    const said = last?.transcript ?? "";
    const words = normalizeWords(said);
    const current = (step.kind === "add" || step.kind === "more") && step.group.groupId === g.groupId;
    const has = (x: string | undefined) => x !== undefined && normalizeWords(x).length > 0 && ` ${words.join(" ")} `.includes(` ${normalizeWords(x).join(" ")} `);
    if (!current && !this.mentionsMore(said) && !has(a.name) && !has(a.relationship)) return this.refused("NOT_WHAT_WAS_SAID", "The user did not ask to add anything. Follow the context.");

    if (g.isPeople) {
      const primary = g.missingTag !== null;
      if (a.name !== undefined && !has(a.name)) return this.refused("NOT_WHAT_WAS_SAID", "That name was not heard. Ask for the person's first name.");
      if (a.relationship !== undefined && !has(a.relationship)) return this.refused("NOT_WHAT_WAS_SAID", "That relationship was not heard. Leave it out.");
      if (!a.name && !a.relationship && readYesNo(said) !== "yes") return this.refused("NOT_WHAT_WAS_SAID", "Ask who should be added.");
      if (primary && a.relationship && this.ix.view.speakerIsPrimary) return this.refused("PERSON_1_FIRST", "The first person has to be listed before anybody else. Ask that first.");
      if (a.name && this.ix.people.some((p) => p.name !== null && normalizeWords(p.name)[0] === normalizeWords(a.name!)[0])) {
        this.instead = `${a.name} is already listed. Ask whether the user means somebody else with the same name, or go on.`;
        return this.refused("ALREADY_LISTED", "Somebody with that first name is already listed. Nothing was added.");
      }
      const r = await this.addRecord(g.groupId, { parentId: null, tag: g.addTag }, call.callId, turnId);
      if ("code" in r) return this.refused(r.code, "Nothing was added. Follow the new context.");
      // Name and relationship from the same sentence are only candidates; each is read back.
      const pending: string[] = [];
      const suggest = async (value: string | undefined, match: (f: FieldView) => boolean, what: string) => {
        const f = value === undefined ? undefined : [...this.ix.fields.values()].find((x) => x.address.recordId === r.recordId && match(x));
        if (!f || (valueTokenMinProb(last?.logprobs, value!) ?? 1) < 0.2) return;
        const p = await this.run({ type: "propose", address: f.address, raw: value }, `${call.callId}:${what}`, turnId);
        if (p.ok) pending.push(f.key);
      };
      await suggest(a.name, (f) => f.dataType === "person_name", "name");
      if (!primary && this.ix.view.speakerIsPrimary) await suggest(a.relationship, (f) => f.address.fieldId === this.ix.view.relationshipFieldId, "relationship");
      this.lastAdded = true;
      return { ok: true, code: null, replayed: false, output: { ok: true, status: "added; nothing about this person is confirmed yet", record: r.recordId, pending, revision: this.revision } };
    }

    if (current ? !this.wantsToAdd(step, said) : !this.mentionsMore(said)) return this.refused("NOT_WHAT_WAS_SAID", "The user did not ask to add anything here. Nothing was added. Respond to what they said.");
    let parentId: string | null = null;
    if (g.needsPerson) {
      const heard = readPeople(said, this.ix.people.filter((p) => g.people.includes(p.recordId)), this.ix.view.speakerIsPrimary);
      const only = step.kind === "add" && step.yesAdds?.parentId && readYesNo(said) === "yes" ? step.yesAdds.parentId : null;
      if (heard.ambiguous || (heard.ids.length !== 1 && !only)) {
        this.instead = `Ask whose it is: ${g.people.map((id) => this.ix.people.find((p) => p.recordId === id)!.label).join(", ")}.`;
        return this.refused("PERSON_UNCLEAR", "It is not clear whose this is. Nothing was added.");
      }
      parentId = heard.ids[0] ?? only;
    } else if (current && step.kind === "more" && readYesNo(said) === "no") return this.refused("NOT_WHAT_WAS_SAID", "The user said there is nothing more.");
    const r = await this.addRecord(g.groupId, { parentId, tag: g.addTag }, call.callId, turnId);
    if ("code" in r) return this.refused(r.code, "Nothing was added. Follow the new context.");
    this.focusKey = g.groupId && this.firstOpenOf(r.recordId);
    return { ok: true, code: null, replayed: false, output: { ok: true, status: "added", record: r.recordId, revision: this.revision } };
  }
  private firstOpenOf(recordId: string): string | null {
    const s = this.ix.view.steps.find((x) => "key" in x && x.key.startsWith(`${recordId}/`));
    return s && "key" in s ? s.key : null;
  }

  private readBackOf(f: FieldView, display: string): ReadBack {
    const { who, others } = ownerOf(this.ix, f);
    return buildReadBack(f, display, this.ix.people.map((p) => p.label), who, others);
  }

  // -------------------------------------------------------------------------
  // Replies and playback, reported by the voice runtime

  /** A reply started. Remembers what it was meant to say, and at which revision. */
  onReplyStarted(replyId: string, basisTurn: number) {
    if (!this.draft) return;
    const { context, asksBasis } = this.draft;
    const s = context.step;
    this.replies.set(replyId, {
      step: s, revision: context.revision, basisTurn, asksBasis, readBackId: s.kind === "confirm" ? s.candidateId : s.kind === "review" ? `review:${s.field.key}` : null,
      readBack: context.readBack, expects: context.expects, context, said: false, asked: null,
    });
    if (this.replies.size > 40) this.replies.delete(this.replies.keys().next().value as string);
    this.draft = null;
  }
  /**
   * A reply was generated. Checks what it really said against what the user
   * had to hear. Returns the read-back it contains, if it really says the value.
   */
  onReplyText(replyId: string, transcript: string, hasAudio: boolean): string | null {
    const r = this.replies.get(replyId);
    if (!r || !hasAudio) return null;
    const asksIt = asksCurrent(transcript, r.context, this.ix);
    if (r.readBackId !== null && r.readBack) r.said = saysBack(transcript, r.readBack);
    // A plain yes, no or skip counts only for a question that was really asked.
    const partly = r.expects === "request" && r.step.kind === "answer" && r.step.field.dataType !== "boolean" && asksForSomething(transcript);
    if (asksIt || partly || r.readBackId !== null) {
      const before = this.asked.get(r.step.id);
      this.asked.set(r.step.id, { first: before?.first ?? r.basisTurn, last: r.basisTurn });
      r.asked = { before };
    }
    if (r.asksBasis && this.amount && /tax|gross/i.test(transcript)) this.amount.basisAskedAt = r.basisTurn;
    const heard = r.expects === null || (r.expects === "read_back" ? r.said : r.expects === "question" ? asksIt : asksIt || r.said || asksForSomething(transcript));
    if (heard) this.undelivered = false;
    else this.missing = r;
    return r.said ? r.readBackId : null;
  }
  /** The reply produced no speech at all, for example because the provider failed. */
  onReplyMissing(replyId: string) {
    const r = this.replies.get(replyId);
    if (r) this.missing = r;
  }
  /** The latest reply, if it did not say what the user had to hear. Decided on once it is known whether it called a tool. */
  private missing: ReplyRecord | null = null;
  /** Ask for it once more at once. If that fails too, stop and say so on the page; the user can ask for it any time. */
  private omitted(r: ReplyRecord) {
    const at = "field" in r.step ? { fieldId: r.step.field.address.fieldId, ...(r.step.field.address.recordId ? { recordId: r.step.field.address.recordId } : {}) } : {};
    this.deps.record({ kind: r.expects === "read_back" ? "read_back" : "question", status: "not_said", code: r.step.kind, ...at });
    const id = `${r.step.id}@${r.revision}`;
    if (this.recovered !== id) {
      this.recovered = id;
      this.mustRepeat = true;
    } else {
      this.undelivered = true;
      this.deps.record({ kind: "question", status: "undelivered", code: r.step.kind, ...at });
    }
  }
  /** The step and revision the automatic repeat was already used for. */
  private recovered: string | null = null;
  private mustRepeat = false;
  private again = false;
  /** Neither the reply nor the automatic repeat said it. */
  private undelivered = false;
  /** True once after a reply that left out the question or value it had to say. */
  takeRepeat(): boolean {
    if (this.missing) this.omitted(this.missing);
    this.missing = null;
    const r = this.mustRepeat;
    this.mustRepeat = false;
    if (r) this.again = true;
    return r;
  }
  /** The reply called a tool or was cut off: whatever comes next takes care of the question. */
  dropRepeat() {
    this.missing = null;
    this.mustRepeat = false;
  }
  /** The reply finished playing, or was cut off. Only a complete read-back of the current value counts. */
  onPlayback(replyId: string, outcome: "delivered" | "interrupted", currentTurn: number): boolean {
    const r = this.replies.get(replyId);
    if (r && outcome === "interrupted" && r.asked && r.readBackId === null) {
      // The question was cut off: a yes, no or skip after it may not be about it.
      if (r.asked.before) this.asked.set(r.step.id, r.asked.before);
      else this.asked.delete(r.step.id);
      r.asked = null;
      this.deps.record({ kind: "question", status: "interrupted", code: r.step.kind });
    }
    if (!r || r.readBackId === null || !("field" in r.step)) return false;
    if (outcome === "interrupted") {
      const rb = this.readBacks.get(r.readBackId);
      if (rb) rb.deliveredAtTurn = null;
    } else if (r.said) this.readBacks.set(r.readBackId, { key: r.step.field.key, id: r.readBackId, revision: r.revision, deliveredAtTurn: currentTurn });
    if (outcome === "interrupted" || r.said) this.deps.record({ kind: "read_back", status: outcome, version: r.revision, fieldId: r.step.field.address.fieldId, ...(r.step.field.address.recordId ? { recordId: r.step.field.address.recordId } : {}) });
    return outcome === "interrupted" || r.said;
  }

  // -------------------------------------------------------------------------
  // For tools and the page

  private describeStep(step: Step): Record<string, unknown> {
    const c = buildContext({ ix: this.ix, registry: this.deps.registry, step, readBackState: "needed", notes: [], instead: null, lead: null, purpose: null, tools: this.toolsFor(step, ""), onScreen: this.onScreen, correcting: null, opening: null, acts: true });
    return {
      ok: true, revision: this.revision, kind: step.kind, about: c.subject,
      ...("field" in step ? { section: this.ix.view.sections.find((s) => s.sectionId === step.field.sectionId)!.title, question: step.field.question, answer_type: step.field.dataType, options: step.field.choices.map((o) => o.label), needs: step.kind === "confirm" ? "confirmation" : step.kind === "review" ? "checking again" : "answer" } : "prompt" in step ? { list: step.group.groupId, question: step.prompt } : {}),
      ...(step.kind === "confirm" ? { pending: step.display, candidate_id: step.candidateId } : {}),
    };
  }
  private summary(): Record<string, unknown> {
    const v = this.ix.view;
    return {
      ok: true, revision: v.revision, confirmed: v.progress.confirmed, known_required: v.progress.required,
      people: this.ix.people.map((p) => ({ name: p.label, number: p.number, relationship: p.relationship, open_questions: p.open })),
      sections: v.sections.filter((s) => s.applicability === "applicable" && s.required > 0).map((s) => ({ title: s.shortTitle, confirmed: s.confirmed, required: s.required })),
      for_the_screen: screenOnly(this.ix, this.onScreen).length, note: "Not finished and not submitted. Signatures and some parts are completed by hand.",
    };
  }

  /** What the page shows. The values come from the page's own authorized view; this is only the focus. */
  snapshot() {
    const s = this.step;
    const rb = s.kind === "confirm" ? this.readBacks.get(s.candidateId) : undefined;
    return {
      revision: this.revision, kind: s.kind, key: "field" in s ? s.field.key : null, listId: "group" in s ? s.group.groupId : null, prompt: "field" in s ? s.field.question : "prompt" in s ? s.prompt : null,
      personId: "field" in s ? (this.ix.personOf(s.field)?.recordId ?? null) : null,
      readBack: s.kind === "confirm" ? (rb && rb.revision === this.revision && rb.deliveredAtTurn !== null ? ("delivered" as const) : ("needed" as const)) : null,
      /** "failed": the question could not be said, also not on the automatic second try. */
      delivery: this.undelivered ? ("failed" as const) : ("ok" as const),
      saving: this.uncertain === null ? ("ok" as const) : ("unclear" as const), started: this.opened,
    };
  }
}

/** The speaker says it about themselves. "I think", "I don't know" and "my mother" are not that. */
const ownAnswer = (said: string): boolean =>
  /\b(?:i['’]?m\b(?! (?:not sure|sure|sorry|afraid|helping|calling|here))|i am\b(?! (?:not sure|sure|sorry|afraid|helping|calling|here))|i was|i work|i make|i earn|i get|i live|i do\b(?! not (?:know|think|remember|believe))|i don['’]?t(?! (?:know|think|remember|believe|want to|have (?:it|that|her|his)))|i receive|my (?:own|birthday|date of birth|address|phone|number|cell|email|pay|income|job|employer|last name|social))\b/i.test(said);

const UNCLEAR_LEAD = "Sorry, I didn't catch that clearly.";
const OFFER = " You can also type it on screen, or skip it for now.";
/** Said before the question when an answer could not be used. Other reasons ask for one missing part instead. */
const LEADS: Record<string, string> = {
  TRANSCRIPT_UNCERTAIN: UNCLEAR_LEAD, NOT_WHAT_WAS_SAID: "Sorry, I want to be sure I get this right.", ANSWER_YES_OR_NO: "I need a clear yes or no for this one.", NOT_ASKED_YET: "", CHOICE_UNCLEAR: "I'm not sure which one you mean.", SEVERAL_READINGS: "I heard more than one answer, and I need just one.",
};

/** What to ask when the form engine refuses a grounded value. */
const REFUSED: Record<string, string> = {
  DATE_IN_FUTURE: "That date is in the future. Say so and ask for the date again.", INVALID_DATE: "That is not a valid date. Ask for the month, day and year again.", AMBIGUOUS_DATE: "Ask for the full date with a four-digit year.",
  INVALID_FORMAT: "Say that this can't be used as it is and ask for it again.", OUT_OF_RANGE: "That number can't be right for this question. Ask again.", TOO_LONG: "That is too long. Ask for a shorter answer.", EXCLUSIVE_OPTION: "\"None\" can't be combined with other choices. Ask which it is.",
  REFERENCE_OUT_OF_SCOPE: "This question is only about people who want health coverage. Say so and ask again.", UNKNOWN_RECORD: "That person is no longer listed. Ask again.", FIELD_NOT_APPLICABLE: "That question no longer applies. Go on with the context.",
};
