import type { ApplicationCommand } from "../application/commands";
import { isClarificationReason } from "../application/clarification";
import type { CommandStatus, ExecuteResult } from "../application/repository";
import type { ApplicationView, FieldView } from "../application/view";
import type { FormRegistry } from "../form-engine";
import { evaluateEvidence, normalizeWords, type UtteranceTurn } from "../harness/confirmation-evidence";
import { resolveNameEvidence } from "../harness/name-evidence";
import { valueTokenMinProb } from "../transcript/quality";
import { ADDRESS_PARTS, NAMES_A_PART, otherThanAddress, partOfStreet, partsFromDisplay, readAddress } from "./address";
import { answerLine, asksCurrent, buildContext, correctable, type VoiceContext } from "./context";
import { callsOff, wantsChange } from "./intent";
import { kindOf, soundedLike } from "./plausible";
import { onlyLetters, soundsSpelled, Spelling, type SpellingAsk } from "./spelling";
import { type ContextMode, MAX_TURNS, PARTIAL_VIEW, refersBack, type Selection } from "./selection";
import { doubtfulIn, ground, type GroundingInput, heardTogether, readPeople, soundsLikeAnswer, voiceSupport, yesFromPhrases } from "./grounding";
import { asksForSomething, entryNameOf, mentions, ownerOf, plainWords, promptFor } from "./prompts";
import { fitsOf } from "./target";
import { buildGroupReadBack, buildReadBack, normalizeAddressWords, type ReadBack, saysBack, speakable } from "./read-back";
import { asksToHearQuestion, readAmounts, readDigits, readEmails, readPayBasis, readPhoneDigits, readPlainYesNo, readPostpone, readYesNo } from "./speech";
import { answerConfirms, type ConfirmationPlan, IMMEDIATE_ONLY, policyOf } from "./policy";
import { PartsCollector, type Reading } from "./structured";
import { type ConfirmItem, currentStep, indexView, screenOnly, type Step, type ViewIndex } from "./steps";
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
  kind: "context_built" | "grounding" | "command" | "confirmation" | "read_back" | "application_changed" | "applicability_changed" | "focus" | "outcome_unclear" | "sensitive_number_ignored" | "question" | "uncertain_speech_ignored" | "revision" | "structured" | "group" | "change_request" | "tool_arguments";
  code?: string;
  status?: string;
  fieldId?: string;
  recordId?: string;
  version?: number;
  durationMs?: number;
  reason?: string;
  /** Confirmation: which attempt, for which candidates, from which user turns, and how many earlier ones failed. */
  attempt?: number;
  candidates?: string;
  turns?: string;
  retry?: number;
  /** Read-back at that moment: needed, delivered or interrupted. */
  readBack?: string;
  /** Who made a new application revision: voice, screen, or found out after an unclear failure. */
  origin?: "voice" | "screen" | "reconciled";
  /** Parts of a structured answer, as "name:state". Never their content. */
  parts?: string;
  /** Names of the parts that were asked for, newly understood, replaced, or not understood. */
  asked?: string;
  accepted?: string;
  corrected?: string;
  unclear?: string;
  /** Answers confirmed together: how many were saved, of how many. */
  saved?: number;
  count?: number;
}

export interface ConversationDeps {
  registry: FormRegistry;
  port: ApplicationPort;
  phrases: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  /** Stable command ID for one intended action: the same input always gives the same ID. */
  commandId: (action: string) => string;
  record: (e: ConversationEvent) => void;
  /** Which answers may be confirmed together. Without it every answer is confirmed on its own. */
  plan?: ConfirmationPlan;
  clock?: () => number;
  /** "bounded": each reply sees only what it needs (selection.ts). Default "full". */
  context?: ContextMode;
  /**
   * Once `when` is confirmed "Yes", the contact person is the person listed first: each empty field of
   * that person (value) takes the confirmed answer of the contact (key) instead of being asked again.
   */
  sameAnswers?: { when: string; from: Readonly<Record<string, string>> };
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
  /** Bounded mode, and not standalone: the part of the conversation this reply needs. */
  select?: Selection;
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
  /** Every complete read-back starts a new attempt. Only what is said after it can confirm. */
  attempt: number;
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
  /** The reply asked for a missing part of a spelling. */
  gapAsk: boolean;
  /** This reply marked its question as asked; `before`: what was there earlier, for when it turns out to be cut off. */
  asked: { before: { first: number; last: number } | undefined } | null;
}

/** Besides what `wantsChange` finds. These offer the tool for changes; they do not force it. */
const CORRECTION = ["wrong", "mistake", "actually", "earlier", "go back", "incorrect"];
const MORE = ["another", "also", "second", "too", "as well", "one more", "add"];
const FAILURES_BEFORE_OFFER = 2;
const FAILURES_BEFORE_SCREEN = 4;
const MISSING_PARTS_ALLOWED = 2;
const MAX_CHAIN = 4;
/** Read-backs that led to neither a yes nor a no. Then the answer is left to be confirmed on screen. */
const CONFIRM_TRIES = 3;
/** Changes the user asked for that did not go through. Then they are told to use the screen. */
const CHANGE_TRIES = 3;
const RECENT_ANSWERS = 4;
const SAME_KIND_ANSWERS = 6;
const OTHER_PENDING = 4;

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
  private draft: { context: VoiceContext; asksBasis: boolean; gapAsk?: boolean } | null = null;
  /** The next reply asks for a missing part of a spelling. */
  private gapAsking = false;
  private readonly clock: () => number;
  private readonly plan: ConfirmationPlan;
  /** A pending answer the user is changing: it is asked, not read back. */
  private editing: string | null = null;
  private readonly alone = new Set<string>();
  /**
   * The user asked to change a confirmed answer, and no tool call has taken that up yet. It is made from their words only and is kept
   * until the answer is found, they call it off, or it failed too often. It records nothing: the new value still needs grounding,
   * read-back and a yes. `said`: everything said about it. `asking`: what the assistant asks to find the answer that is meant.
   */
  private wish: { said: string; since: number; turn: number; asking: string | null; /** Answers that were offered, in the order they were said. */ options: string[] } | null = null;
  private changeTries = 0;
  /** A name being spelled letter by letter, for one question of one person. `whole`: the complete spelling, while it is checked. */
  private spelling: Spelling | null = null;
  private spelled: { key: string; turn: UtteranceTurn } | null = null;
  /** The newest user turn a reply was made for. Turns after it that came together are read in order. */
  private readTo = -1;
  /** What is asked about now (recoveryScope), and the first user turn that belongs to it. Older turns are about something else. */
  private scopeAt: { scope: string; from: number } = { scope: "", from: 0 };
  /** The question for which the user was told to type the answer on screen. */
  private typeHere: string | null = null;
  /** Turns that asked for a change of something else: no part of the open question's answer. */
  private readonly asides = new Set<number>();
  private readonly collectors = new Map<string, PartsCollector>();
  private readonly confirmTries = new Map<string, number>();
  private attempts = 0;
  /** Asked instead of the next read-back; see ContextInput. */
  private ask: string | null = null;
  // Bounded mode only. None of this decides about an answer.
  /** The accepted turns the next reply is made from, and whether it follows a tool call. */
  private basis: { turns: readonly UtteranceTurn[]; afterTool: boolean } = { turns: [], afterTool: false };
  /** The question being talked about, and the last turn before it came up. */
  private topic: { key: string | null; since: number } = { key: null, since: -1 };
  /** The last reply was cut off: the user may not have heard it. */
  private cutOff = false;
  /** Questions confirmed in this call, newest first. */
  private recent: string[] = [];

  private constructor(private readonly deps: ConversationDeps, view: ApplicationView) {
    this.ix = indexView(view);
    this.plan = deps.plan ?? IMMEDIATE_ONLY;
    this.clock = deps.clock ?? (() => performance.now());
  }
  static async open(deps: ConversationDeps): Promise<ApplicationConversation> {
    return new ApplicationConversation(deps, await deps.port.load());
  }

  get bounded(): boolean {
    return this.deps.context === "bounded";
  }
  get revision(): number {
    return this.ix.view.revision;
  }
  get step(): Step {
    const s = currentStep(this.ix, { focusKey: this.focusKey, reopened: this.reopened, personId: this.personId, onScreen: this.onScreen, plan: this.plan, editing: this.editing, alone: this.alone });
    const asking = s.kind === "answer" ? this.collectors.get(s.field.key)?.asking : null;
    if (s.kind !== "answer" || !asking) return s;
    const c = this.collectors.get(s.field.key)!;
    const ask = asking === "which" ? "Which part is wrong: the street, the apartment, the city, the state or the ZIP code?" : asking === "line1" && c.street ? `What is the house number on ${c.street}?` : c.def(asking).ask;
    return { ...s, id: `${s.id}#${asking}`, part: { key: asking, ask } };
  }

  // -------------------------------------------------------------------------
  // Keeping up with the saved application

  private adopt(view: ApplicationView, elsewhere: boolean, origin: "voice" | "screen" | "reconciled" = elsewhere ? "screen" : "voice") {
    const before = new Map(this.ix.view.sections.map((s) => [s.sectionId, s.applicability]));
    const changed = view.revision !== this.ix.view.revision;
    const waiting = elsewhere && changed ? [...this.ix.fields.values()].filter((f) => f.pending || this.onScreen.has(f.key)) : [];
    this.ix = indexView(view);
    if (!changed) return;
    this.deps.record({ kind: "revision", version: view.revision, origin });
    for (const f of waiting) if (f.state !== "confirmed" && this.ix.fields.get(f.key)?.state === "confirmed") this.deps.record({ kind: "question", status: "confirmed_on_screen", code: f.pending ? "confirm" : "answer", ...whereIs(f) });
    for (const s of view.sections) {
      if (before.get(s.sectionId) === s.applicability) continue;
      this.deps.record({ kind: "applicability_changed", code: s.sectionId, status: s.applicability });
      if (s.applicability === "applicable" && !["implemented", "informational"].includes(s.implementation)) this.notes.push(`Because of this answer, "${s.title}" is also needed. Tell the user it can't be filled in by voice and will be listed on the review page, then continue.`);
      else if (s.applicability === "applicable" && s.isAppendix) this.notes.push(`"${s.title}": the printed form needs extra pages for this. Nothing else to do now.`);
    }
    if (elsewhere) {
      // What was read back belongs to an older revision: confirmationVerdict refuses it, so it is read again.
      // Parts of an address that was meanwhile filled in on screen are out of date.
      for (const key of this.collectors.keys()) { const f = this.ix.fields.get(key); if (!f || f.confirmed !== null || f.pending) this.collectors.delete(key); }
      this.deps.record({ kind: "application_changed", version: view.revision });
      this.notes.push("The application was just changed on screen. Use only the values in this context.");
    }
  }

  /** Looks for a change made on screen. Also the moment an ended permission is noticed. */
  async refresh(): Promise<boolean> {
    if (this.uncertain !== null) await this.settle();
    const started = this.clock();
    if ((await this.deps.port.revision()) === this.revision) return false;
    const view = await this.deps.port.load();
    this.adopt(view, true);
    this.dropStaleSpelling();
    this.deps.record({ kind: "command", code: "load", status: "ok", durationMs: Math.round(this.clock() - started) });
    return true;
  }

  /**
   * The page says it saved something. Several quick edits, an edit of some
   * other question, or a notice about a change already known must not disturb
   * the conversation: only "obsolete" means that what is being asked or read
   * back right now is out of date.
   */
  async noticeChange(): Promise<"none" | "quiet" | "obsolete"> {
    const before = this.step;
    const asked = promptFor(this.ix, before)?.text;
    if (!(await this.refresh())) return "none";
    const now = this.step;
    const same = now.id === before.id && promptFor(this.ix, now)?.text === asked;
    if (same) this.notes = [];
    return same ? "quiet" : "obsolete";
  }

  /** Finds out whether an unclear command was applied. Throws if that is still not possible. */
  private async settle(): Promise<CommandStatus> {
    const id = this.uncertain!;
    const r = await this.deps.port.reconcile(id);
    this.uncertain = null;
    this.deps.record({ kind: "outcome_unclear", status: r.command.applied ? "was_applied" : "was_not_applied", version: r.view.revision });
    this.adopt(r.view, false, "reconciled");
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
    if (r.ok && at && (command.type === "confirm" || command.type === "reaffirm")) {
      const key = at.recordId ? `${at.recordId}/${at.fieldId}` : at.fieldId;
      this.recent = [key, ...this.recent.filter((k) => k !== key)].slice(0, RECENT_ANSWERS);
    }
    return r;
  }

  // -------------------------------------------------------------------------
  // Building the next reply

  /** Turns that can answer the current step: everything said since it was first asked. */
  private replyTurns(step: Step, turns: readonly UtteranceTurn[]): UtteranceTurn[] {
    const first = this.asked.get(step.id)?.first;
    return first === undefined ? turns.slice(-1) : turns.filter((t) => t.userTurnSeq > first && (t === turns.at(-1) || !this.asides.has(t.userTurnSeq)));
  }
  private groundingInput(f: FieldView, step: Step, turns: readonly UtteranceTurn[]): Omit<GroundingInput, "value"> {
    // A spelling collected over several turns is judged as one: only its letters, each with its own confidence.
    if (this.spelled?.key === f.key && turns.at(-1)?.userTurnSeq === this.spelled.turn.userTurnSeq) turns = [this.spelled.turn];
    const last = turns.at(-1)?.userTurnSeq ?? -1;
    const askedAt = this.asked.get(step.id)?.last;
    const partial = this.amount?.key === f.key ? this.amount : null;
    return {
      field: f, turns: this.replyTurns(step, turns), allTurns: turns,
      asked: step.kind === "answer" && step.field.key === f.key && askedAt !== undefined && last > askedAt,
      amount: partial?.amount ?? null, basisAsked: partial !== null && partial.basisAskedAt !== null && last > partial.basisAskedAt,
      correcting: this.reopened === f.key,
      people: this.ix.people, speakerIsPrimary: this.ix.view.speakerIsPrimary, phrases: this.deps.phrases[f.address.fieldId] ?? {},
    };
  }

  private toolsFor(step: Step, said: string): ApplicationToolName[] {
    const correcting = this.wish !== null || this.wantsCorrection(said);
    const base: ApplicationToolName[] = ["get_current_question", "get_application_summary", ...(correcting ? (["correct_answer"] as const) : []), ...(this.ix.people.length > 1 ? (["select_record"] as const) : [])];
    switch (step.kind) {
      case "answer": return ["propose_answer", "defer_question", ...base, ...(this.mentionsMore(said) ? (["add_record"] as const) : [])];
      case "confirm": if (step.items) return base; return ["confirm_answer", "propose_answer", "defer_question", ...base];
      case "review": return ["reaffirm_answer", "propose_answer", "defer_question", ...base];
      case "add": return ["add_record", "defer_question", ...base];
      case "more": return ["add_record", "complete_collection", "defer_question", ...base];
      case "done": return [...base, ...(this.mentionsMore(said) ? (["add_record"] as const) : [])];
    }
  }
  private wantsCorrection(said: string) {
    const w = ` ${normalizeWords(said).join(" ").replace(/\b(?:nothing(?: is|s)?|not|isnt) wrong\b/g, "")} `;
    return wantsChange(said) || CORRECTION.some((c) => w.includes(` ${c} `));
  }
  private mentionsMore(said: string) {
    const w = ` ${normalizeWords(said).join(" ")} `;
    return MORE.some((c) => w.includes(` ${c} `));
  }

  private compose(o: { said: string; acts: boolean; tools?: readonly ApplicationToolName[]; opening?: "new" | "resume" | null; /** Say the question or read-back even if it was already heard. */ again?: boolean }): VoiceContext {
    this.dropStaleSpelling();
    const step = this.step;
    const id = step.kind === "confirm" ? step.candidateId : step.kind === "review" ? `review:${step.field.key}` : null;
    const rb = id === null ? undefined : this.readBacks.get(id);
    const started = this.clock();
    const context = buildContext({
      ix: this.ix, registry: this.deps.registry, step, readBackState: !o.again && rb?.deliveredAtTurn != null && rb.revision === this.revision ? "delivered" : "needed",
      notes: this.notes, instead: this.instead, lead: this.lead, purpose: this.purpose, ask: this.ask, plan: this.plan, tools: o.tools ?? this.toolsFor(step, o.said), onScreen: this.onScreen, correcting: this.wish?.said || (this.wantsCorrection(o.said) ? o.said : null), opening: o.opening ?? null, acts: o.acts,
      ...(this.bounded ? { state: this.stateFor(step, o.said) } : {}),
    });
    if (this.saveTrouble) context.expects = null;
    this.saveTrouble = false;
    this.draft = { context, asksBasis: this.asksBasis, gapAsk: this.gapAsking };
    this.gapAsking = false;
    this.notes = [];
    this.instead = null;
    this.lead = null;
    this.purpose = null;
    this.ask = null;
    this.asksBasis = false;
    this.deps.record({ kind: "context_built", durationMs: Math.round((this.clock() - started) * 100) / 100, code: step.kind, version: this.revision, status: `tools:${context.stats.tools} facts:${context.stats.facts} chars:${context.stats.characters}`, ...("field" in step ? { fieldId: step.field.address.fieldId, ...(step.field.address.recordId ? { recordId: step.field.address.recordId } : {}) } : {}) });
    return context;
  }
  // -------------------------------------------------------------------------
  // Bounded mode: what the model needs to know and to hear (selection.ts)

  /** Known to the server, and otherwise only to be found in the conversation. */
  private stateFor(step: Step, said: string): string[] {
    const lines = [PARTIAL_VIEW];
    if (this.cutOff) lines.push("Your last reply was cut off. The user may not have heard the end of it.");
    const c = step.kind === "answer" ? this.collectors.get(step.field.key) : undefined;
    if (c) {
      const open = c.defs.filter((d) => d.required && !c.parts.get(d.key)?.value).map((d) => d.name);
      const heard = c.defs.filter((d) => c.parts.get(d.key)?.value).map((d) => `${d.name.replace(/^(?:the|an?) /, "")} "${c.parts.get(d.key)!.value!}"`);
      if (heard.length) lines.push(`Heard so far, not confirmed: ${heard.join(", ")}.`);
      if (open.length) lines.push(`Still missing: ${open.join(", ")}.`);
    }
    const shown = new Set(step.kind === "confirm" && step.items ? step.items.map((i) => i.field.key) : "field" in step ? [step.field.key] : []);
    const waiting = [...this.ix.fields.values()].filter((f) => f.pending && !shown.has(f.key)).slice(0, OTHER_PENDING);
    if (waiting.length) lines.push("Also noted, not confirmed yet and not asked about now:", ...waiting.map((f) => `- ${f.question} ${speakable(f, f.pending!.display)}`));
    if (said && this.wantsCorrection(said)) {
      const last = this.recent.map((k) => this.ix.fields.get(k)).filter((f): f is FieldView => f !== undefined && f.confirmed !== null);
      if (last.length) lines.push("Confirmed most recently, newest first (reference: question and answer):", ...last.map((f) => answerLine(this.ix, f)));
    }
    if (said && refersBack(said) === "answer") {
      const alike = this.sameKind(step);
      if (alike.length) lines.push("Confirmed answers of the same kind, in case the user means one of them. They do not answer this question: ask the user to say the answer itself.", ...alike.map((f) => answerLine(this.ix, f)));
    }
    return lines;
  }
  private sameKind(step: Step): FieldView[] {
    if (!("field" in step)) return [];
    return [...this.ix.fields.values()].filter((f) => f.confirmed !== null && f.dataType === step.field.dataType && f.key !== step.field.key && !["boolean", "enum", "multi_select"].includes(f.dataType)).slice(0, SAME_KIND_ANSWERS);
  }
  /** Called with every context: notices that the talk has moved on to another question. */
  private follow(step: Step): void {
    const key = "field" in step ? step.field.key : "group" in step ? step.group.groupId : step.kind;
    if (this.topic.key !== key) this.topic = { key, since: this.basis.turns.at(-1)?.userTurnSeq ?? -1 };
  }
  private select(step: Step, toolChoice: Reply["toolChoice"]): Selection {
    const { turns, afterTool } = this.basis, last = turns.at(-1);
    const forced = typeof toolChoice === "object";
    // A forced call can only record what was said about this question, so nothing earlier can help it.
    const back = last && !forced && !afterTool ? refersBack(last.transcript ?? "") : null;
    if (back === "conversation") return { whole: "asks_about_conversation" };
    if (back === "answer" && this.sameKind(step).length === 0) return { whole: "earlier_reference" };
    // An answer can take several turns: spelling, an address, words split by a pause. Lists only ever look at the last one.
    const needed = turns.filter((t) => t === last || t.userTurnSeq > this.heardUpTo || (this.wish !== null && t.userTurnSeq >= this.wish.since) || ("field" in step && t.userTurnSeq > this.topic.since));
    if (needed.length > MAX_TURNS) return { whole: "too_many_turns" };
    return { turns: needed.map((t) => t.userTurnSeq), lastReply: !afterTool && (toolChoice === "auto" || this.cutOff), toolResults: afterTool };
  }

  private reply(context: VoiceContext, toolChoice: Reply["toolChoice"], forget = false): Reply {
    const standalone = toolChoice === "none" && context.exact;
    if (this.bounded) this.follow(context.step);
    return { ...(this.bounded && !standalone ? { select: this.select(context.step, toolChoice) } : {}), instructions: context.instructions, tools: toolChoice === "none" ? [] : context.tools, toolChoice, forget, forced: typeof toolChoice === "object", standalone };
  }

  async greeting(): Promise<Reply> {
    if (this.deps.sameAnswers) await this.reuseKnown();
    const opening = this.ix.view.progress.confirmed > 0 || this.ix.view.revision > 0 ? "resume" : "new";
    this.opened = true;
    this.basis = { turns: [], afterTool: false };
    return this.reply(this.compose({ said: "", acts: false, opening }), "none");
  }

  /** Says the current question or read-back again, changing nothing. `lead`: what is said in front of it. */
  async repeat(lead: string): Promise<Reply> {
    this.basis = { turns: this.basis.turns, afterTool: false };
    const changed = await this.refresh();
    if (!changed) this.notes = [];
    this.instead = null;
    this.lead = changed ? null : lead;
    if (this.wish?.asking) { this.lead = null; this.instead = `First say: "${lead}" Then: ${this.wish.asking}`; }
    return this.reply(this.compose({ said: "", acts: false, again: true }), "none");
  }
  /**
   * The user said something that could not be understood. Nothing is recorded; the question, the person, what waits for a yes
   * and a change being asked about stay as they are. Each time a little more help, and the last time the screen, because the
   * assistant does not answer further unclear speech until something was understood.
   */
  async unclear(o: { attempt: number; last: boolean }, turns: readonly UtteranceTurn[] = []): Promise<Reply> {
    // Understood words just before the unclear ones ("Emily, E" and then unclear letters) belong to the spelling first.
    const step = this.step, unread = turns.filter((t) => t.userTurnSeq > this.readTo);
    if (unread.length && step.kind === "answer" && step.field.dataType === "person_name") {
      this.readTo = unread.at(-1)!.userTurnSeq;
      this.spell(step, turns, unread, unread.at(-1)!);
      this.lead = null;
      this.ask = null;
      this.spelled = null;
    }
    const f = "field" in this.step ? this.step.field : null, spelled = f?.dataType === "person_name" || f?.dataType === "email";
    const lead = o.last
      ? "Sorry, I'm still having trouble hearing you. You can type it on screen at any time, in the box for this question, or try once more."
      : o.attempt >= 2
        ? `Sorry, I still didn't catch that. ${spelled ? "You can spell it slowly, one letter at a time, or type it on screen." : "You can say it again, or type it on screen."}`
        : "Sorry, I didn't catch that.";
    this.deps.record({ kind: "question", status: "unclear_speech", retry: o.attempt, ...(f ? whereIs(f) : {}) });
    if (o.last && f) this.typeHere = f.key;
    // In the middle of a spelling: only the part that was not understood is asked for, never the whole name again.
    this.dropStaleSpelling();
    if (this.spelling && this.spelling.letters.length + (this.spelling.spoken ? 1 : 0) > 0 && !o.last) {
      this.spelling.missed();
      await this.refresh();
      return this.spellingReply(this.spelling, o.attempt >= 2 ? "Sorry, I still didn't catch those letters. You can also type the name on screen." : "Sorry, I didn't catch those letters.");
    }
    // The question or read-back was heard to the end: the first time, a short request is enough. From the second time on it is said again.
    if (o.attempt === 1 && !o.last && !this.wish && this.heardCompletely(this.step)) {
      if (await this.refresh()) return this.repeat(lead);
      this.notes = [];
      this.lead = null;
      this.instead = `Say exactly: "${lead} Could you say that again?" Then stop and wait.`;
      return this.reply(this.compose({ said: "", acts: false }), "none");
    }
    return this.repeat(lead);
  }
  /** The current question, or the read-back that waits for a yes, was heard to the end and nothing cut it off since. */
  private heardCompletely(step: Step): boolean {
    if (this.cutOff) return false;
    if (step.kind === "confirm") return (this.readBacks.get(step.candidateId)?.deliveredAtTurn ?? null) !== null;
    return step.kind === "answer" && !("part" in step && step.part) && this.asked.has(step.id);
  }
  /** The user asked on the page to hear the question again, after it could not be said. */
  retry() {
    this.recovered = null;
    this.undelivered = false;
    this.again = true;
  }

  /** After tool results, or after a change on screen. */
  async continue(turns: readonly UtteranceTurn[]): Promise<Reply> {
    this.basis = { turns, afterTool: this.chain > 0 };
    await this.refresh();
    // Person 1 may just have been added on screen.
    if (this.deps.sameAnswers) await this.reuseKnown();
    const said = turns.at(-1)?.transcript ?? "";
    // The user asked for a change and nothing took it up: the call was refused, was another one, or never came.
    if (this.wish && !this.wish.asking) {
      this.again = false;
      this.lastAdded = false;
      this.recover();
      return this.reply(this.compose({ said: "", acts: false, again: true }), "none");
    }
    if (this.again) {
      if (this.wish?.asking) this.instead = this.wish.asking;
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
    this.basis = { turns, afterTool: false };
    this.chain = 0;
    this.addedInTurn = false;
    this.recovered = null;
    this.undelivered = false;
    this.mustRepeat = false;
    this.missing = null;
    this.again = false;
    if (this.wish && !this.wish.asking) this.wish = null;
    const last = turns.at(-1);
    const said = last?.transcript ?? "";
    const before = this.step.id;
    this.dropStaleSpelling();
    const unread = turns.filter((t) => t.userTurnSeq > this.readTo);
    this.readTo = last?.userTurnSeq ?? this.readTo;
    // What was said still counts if the change on screen was about something else.
    const changed = (await this.refresh()) && this.step.id !== before;
    if (!changed) this.notes = this.notes.filter((n) => !n.startsWith("The application was just changed"));
    let step = this.step;

    const digits = readDigits(said);
    const takesDigits = "field" in step && ["phone", "address", "money", "date"].includes(step.field.dataType);
    if (digits.length === 9 && !takesDigits) {
      this.deps.record({ kind: "sensitive_number_ignored" });
      this.lead = "ID numbers are never taken by voice, so nothing was recorded. They are written on the form by hand.";
      return this.reply(this.compose({ said: "", acts: false, again: true }), "none", true);
    }
    // The answer was given while looking at, or hearing about, an older state.
    if (changed) return this.reply(this.compose({ said: "", acts: false }), "none");
    // "No, the spelling misses the starting S": about the answer just given, not the question now open.
    const opened = step.kind === "answer" ? step.field : null;
    const earlier = last && !changed && opened ? this.correctsEarlier(opened, said, last) : null;
    if (earlier === "which" && opened) {
      this.ask = `Which one should I change: ${this.nameOf(this.ix.fields.get(this.lastProposed!.key)!)} or ${this.nameOf(opened)}?`;
      this.lead = "Sure.";
      return this.reply(this.compose({ said: "", acts: false }), "none");
    }
    if (earlier && earlier !== "which") {
      this.editing = earlier.key;
      this.focusKey = earlier.key;
      // Read back and confirmed on its own, before the question that was open goes on.
      this.alone.add(earlier.key);
      this.deps.record({ kind: "change_request", status: "reopened", ...whereIs(earlier) });
      step = this.step;
    }
    const spelt = last && !changed ? this.spell(step, turns, unread, last) : null;
    if (spelt) return spelt;
    const open = last && this.wish?.asking ? this.answerWish(turns, last) : null;
    if (open) return open;
    if (last && step.kind === "answer" && this.reopened === step.field.key && step.field.confirmed !== null && callsOff(said)) {
      this.collectors.delete(step.field.key);
      await this.setAside(step.field, "deferred", `reply:${last.userTurnSeq}`, `turn_${last.userTurnSeq}`);
      this.deps.record({ kind: "change_request", status: "called_off", ...whereIs(step.field) });
      this.lead = "Okay, nothing was changed.";
      return this.reply(this.compose({ said: "", acts: false, again: true }), "none");
    }
    // "What's the next question?", "Ask me again.": the plan has the answer. Nothing is skipped or recorded.
    if (last && asksToHearQuestion(said)) {
      this.lead = "Sure.";
      this.deps.record({ kind: "question", status: "asked_for" });
      return this.reply(this.compose({ said: "", acts: false, again: true }), "none");
    }
    if (last && (await this.actOnAddress(step, turns, last))) return this.reply(this.compose({ said: "", acts: false }), "none");
    if (last && (await this.actOnPlainReply(step, turns, last))) return this.reply(this.compose({ said: "", acts: false }), "none");
    // A bare yes or no to a question that asks for a name, a date, a place and so on.
    if (step.kind === "answer" && last && this.asked.has(step.id) && !["boolean", "enum", "multi_select"].includes(step.field.dataType) && this.amount?.key !== step.field.key && readPlainYesNo(said) !== "unclear") {
      this.lead = "I need a bit more than a yes or no here.";
      return this.reply(this.compose({ said: "", acts: false }), "none");
    }
    step = this.step; // One answer of a group may have been opened for a change.

    if (step.kind === "answer" && this.amount?.key === step.field.key) this.notes.push(`The user already said the amount is ${this.amount.amount}. Only whether it is before taxes is missing.`);
    const whole = this.lastReply(turns);
    // "Change my pay at Sample Bakery" is about an earlier answer, whatever is being asked now.
    if (last && this.wantsOther(whole, step) && correctable(this.ix, whole, 1).length > 0) return this.forWish({ said: whole, since: last.userTurnSeq, turn: last.userTurnSeq });
    const context = this.compose({ said: whole, acts: true });
    // "Who should be listed first?" - "Robert.": a name is the answer, so it must become the entry.
    if (step.kind === "add" && step.group.isPeople && step.yesAdds === null && !last?.quality?.uncertain && kindOf(said) === null && resolveNameEvidence([{ userTurnSeq: last?.userTurnSeq ?? 0, transcript: said, logprobs: last?.logprobs ?? null }], { about: "other" }).status === "resolved") return this.reply(context, { type: "function", name: "add_record" });
    // Somebody or something to list was named: the reply must be the tool call.
    if ((step.kind === "add" || step.kind === "more") && readYesNo(said) !== "no" && !readPostpone(said).later && this.namesEntry(step, said)) return this.reply(context, { type: "function", name: "add_record" });
    if (step.kind === "confirm" && step.items) return this.reply(context, "auto");
    // Free text and addresses: anything that answers and is not a question or a request goes to the tool, silently.
    if (step.kind === "answer" && ["text", "address"].includes(step.field.dataType) && this.asked.has(step.id) && last && !last.quality?.uncertain && !isRequest(said) && !this.wantsOther(said, step)) return this.reply(context, { type: "function", name: "propose_answer" });
    if ("field" in step && soundsLikeAnswer(this.groundingInput(step.field, step, turns)) && !this.wantsOther(said, step)) return this.reply(context, { type: "function", name: "propose_answer" });
    return this.reply(context, "auto");
  }
  /**
   * The user stopped in the middle of a phone number or an email address ("six one four, five five five"):
   * the reply waits a moment for the rest, so that it does not talk over it, and the pieces are then one
   * answer. Returns what is incomplete, or null to answer now. Never for a question, a request, a skip or doubtful words.
   */
  waitsForMore(turns: readonly UtteranceTurn[]): "phone" | "email" | null {
    const step = this.step, last = turns.at(-1), said = last?.transcript ?? "";
    if (step.kind !== "answer" || !last || !said.trim() || last.quality?.uncertain || said.includes("?") || isRequest(said)) return null;
    const p = readPostpone(said);
    if (p.later || p.blank || readPlainYesNo(said) !== "unclear") return null;
    const mine = this.replyTurns(step, turns);
    if (step.field.dataType === "phone") {
      // The digits said since the last reply without any: an earlier, complete try does not count.
      let digits = "";
      for (const t of [...mine].reverse()) {
        const d = readPhoneDigits(t.transcript ?? "");
        if (!d) break;
        digits = d + digits;
      }
      digits = digits.replace(/^1(?=\d{10}$)/, "");
      return readPhoneDigits(said).length > 0 && digits.length >= 3 && digits.length < 10 ? "phone" : null;
    }
    if (step.field.dataType === "email") {
      const all = mine.map((t) => t.transcript ?? "").join(" ");
      if (readEmails(all).length > 0 || readEmails(said).length > 0) return null;
      // Words but no address yet: "s one smith", "s one smith at".
      const n = normalizeWords(said).length;
      return n > 0 && n <= 8 ? "email" : null;
    }
    return null;
  }

  /** Whether the input gate should take a single letter for a letter: a name is asked for, or being spelled. */
  expectsSpelling(): boolean {
    const s = this.step;
    return s.kind === "answer" && s.field.dataType === "person_name" && (this.asked.has(s.id) || this.spelling?.key === this.recoveryScope());
  }
  /**
   * Letters belong to one question of one person and one change being asked about. As soon as that is no longer what is asked,
   * they are gone, also if the same question comes back later. A change elsewhere on screen leaves them.
   */
  private dropStaleSpelling() {
    const scope = this.recoveryScope();
    if (scope !== this.scopeAt.scope) this.scopeAt = { scope, from: this.readTo + 1 };
    if (this.spelling && this.spelling.key !== scope) {
      this.spelling = null;
      this.deps.record({ kind: "structured", status: "abandoned", code: "spelling" });
    }
  }
  /** What unclear turns are counted for. */
  recoveryScope(): string {
    return `${this.step.id}|${this.wish?.asking ? `change:${this.wish.since}` : ""}`;
  }
  /**
   * Letters of a name, one or a few at a time. Each turn is acknowledged with the letters so far, so that a wrong one can be
   * corrected at once. Complete: the user said so, or there are as many letters as in the name they said. Then the reply must
   * be the tool call, and grounding checks the spelling as one turn. Null: these words are not about the spelling.
   */
  private spell(step: Step, turns: readonly UtteranceTurn[], unread: readonly UtteranceTurn[], last: UtteranceTurn): Reply | null {
    if (step.kind !== "answer" || step.field.dataType !== "person_name") { this.spelling = null; return null; }
    this.dropStaleSpelling();
    const about = step.field.aboutSpeaker ? "speaker" : "other";
    const fresh = unread.filter((t) => !t.quality?.uncertain);
    // The name alone again: what was spelled before no longer counts, and the name is an answer of its own.
    if (this.spelling && fresh.length && !fresh.some((t) => soundsSpelled(t, about)) && resolveNameEvidence([{ userTurnSeq: last.userTurnSeq, transcript: last.transcript ?? "" }], { about }).status === "resolved") {
      this.spelling = null;
      return null;
    }
    const s = this.spelling ?? new Spelling(this.recoveryScope(), about);
    // Doubtful words are never letters: the gate asked for them again, or they are left to the usual checks.
    const took = fresh.filter((t) => this.spelling !== null || soundsSpelled(t, about)).map((t) => s.take(t));
    if (!took.some(Boolean)) return null;
    // "Surbhi." and then "S, U, R,": the name said just before, as an answer to this question, gives the spelling its length.
    if (this.spelling === null && s.spoken === null) {
      const first = fresh.find((t) => soundsSpelled(t, about)), prev = turns.find((t) => first && t.userTurnSeq === first.userTurnSeq - 1);
      const asked = this.asked.get(step.id)?.first ?? Number.MAX_SAFE_INTEGER;
      // Only from this visit to the question, and a name, not a letter of an earlier spelling.
      const r = prev && prev.userTurnSeq > asked && prev.userTurnSeq >= this.scopeAt.from && !prev.quality?.uncertain && !onlyLetters(prev.transcript ?? "") ? resolveNameEvidence([{ userTurnSeq: prev.userTurnSeq, transcript: prev.transcript ?? "" }], { about: step.field.aboutSpeaker ? "speaker" : "other" }) : null;
      if (r?.status === "resolved" && r.source === "spoken" && r.spoken) s.spoken = { name: r.spoken, p: (prev?.logprobs?.length ? Math.min(...prev.logprobs.map((l) => Math.exp(l.logprob))) : null) };
    }
    this.spelling = s;
    if (s.ready) {
      this.spelled = { key: step.field.key, turn: s.asTurn(last.userTurnSeq) };
      return this.reply(this.compose({ said: s.asTurn(last.userTurnSeq).transcript ?? "", acts: true }), { type: "function", name: "propose_answer" });
    }
    return this.spellingReply(s, null);
  }
  /** What is said while a name is spelled: the letters so far, short after the first time, or exactly the part that is missing. */
  private spellingReply(s: Spelling, sorry: string | null): Reply {
    const f = "field" in this.step ? this.step.field : null;
    const next: SpellingAsk = s.next();
    const ordinal = (n: number) => ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"][n - 1] ?? `number ${n}`;
    const list = (xs: readonly string[]) => (xs.length === 1 ? xs[0]! : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)!}`);
    switch (next.kind) {
      case "too_long":
        this.spelling = null;
        this.lead = "That's more than I can take by voice. Please type the name on screen.";
        this.ask = null;
        if (f) this.typeHere = f.key;
        return this.reply(this.compose({ said: "", acts: false, again: true }), "none");
      case "unresolved":
        this.lead = "Sorry, I'm not sure where those letters go.";
        this.ask = "Please spell the whole name again from the start.";
        break;
      case "too_many":
        this.lead = `Sorry, I have more letters than the name ${next.name} has.`;
        this.ask = "Please spell it again from the start.";
        break;
      case "gap":
        this.gapAsking = true;
        this.lead = sorry ?? "I missed some letters.";
        this.ask = next.before.length ? `I have ${next.before.join(", ")}. Which letters come after ${next.before.at(-1)!}?` : "Which letters does it start with?";
        break;
      case "positions":
        this.lead = `I'm not sure about the ${list(next.at.map(ordinal))} letter${next.at.length > 1 ? "s" : ""}.`;
        this.ask = next.at.length === 1 ? `Which letter is ${ordinal(next.at[0]!)}?` : `Please say just those ${next.at.length} letters.`;
        break;
      default:
        // The first time with what to do; then only the letters, and the reminder now and then.
        this.lead = s.letters.length ? `${s.acks === 0 ? "Got it: " : ""}${s.said}.` : "Okay, let's start again.";
        this.ask = s.acks === 0 || s.acks % 4 === 0 || !s.letters.length ? (s.spoken ? "Please go on." : "Please go on, one letter at a time. When you're done, just say: that's it.") : null;
        if (this.ask === null) { this.ask = this.lead; this.lead = ""; }
    }
    s.acks++;
    this.deps.record({ kind: "structured", status: "collecting", code: "spelling", retry: s.letters.length, ...(f ? whereIs(f) : {}) });
    return this.reply(this.compose({ said: "", acts: false }), "none");
  }
  /** The reply has to be the tool call for this change. */
  private forWish(w: { said: string; since: number; turn: number }): Reply {
    this.wish = { ...w, asking: null, options: this.wish?.options ?? [] };
    this.asides.add(w.turn);
    return this.reply(this.compose({ said: w.said, acts: true }), { type: "function", name: "correct_answer" });
  }
  /** The reply to "which one is meant?". Null: it was about something else, and the open question takes it. */
  private answerWish(turns: readonly UtteranceTurn[], last: UtteranceTurn): Reply | null {
    const w = this.wish!, said = last.transcript ?? "";
    const speak = () => this.reply(this.compose({ said: "", acts: false, again: true }), "none");
    if (callsOff(said) || readPostpone(said).later || readPlainYesNo(said) === "no") {
      this.wish = null;
      this.lead = "Okay, nothing was changed.";
      this.deps.record({ kind: "change_request", status: "called_off" });
      return speak();
    }
    const chosen = last.quality?.uncertain ? null : this.ix.fields.get(w.options[position(said, w.options.length)] ?? "");
    if (chosen) {
      this.openForChange(chosen, w.said);
      this.lead = "Sure.";
      return speak();
    }
    const fresh = wantsChange(said) && correctable(this.ix, said, 1).length > 0;
    const helps = fresh || correctable(this.ix, said, 1).length > 0 || this.peopleNamed(said).ids.length > 0 || NUMBERED.test(said);
    if (helps && !last.quality?.uncertain) return this.forWish({ said: fresh ? said : `${w.said} ${said}`.trim(), since: fresh ? last.userTurnSeq : w.since, turn: last.userTurnSeq });
    // Nothing of the request was understood before, so this may as well answer the open question.
    if (!w.said && !asksToHearQuestion(said) && !last.quality?.uncertain) {
      this.wish = null;
      return null;
    }
    if (!asksToHearQuestion(said) && ++this.changeTries >= CHANGE_TRIES) this.giveUpChange();
    else this.instead = w.asking;
    return speak();
  }
  private giveUpChange() {
    this.wish = null;
    this.changeTries = 0;
    this.focusKey = null;
    this.reopened = null;
    this.deps.record({ kind: "change_request", status: "left_for_screen" });
    this.lead = "Sorry, I can't make that change by voice right now. Nothing was changed, and you can change it on screen at any time.";
  }
  /** Nothing took up the user's wish. Says so, and asks for the new answer, or which answer is meant if their words fit several. */
  private recover() {
    const w = this.wish!, meant = this.intended(w.said);
    if (!("field" in meant)) return this.askWhich(w.said, w.since, w.turn, meant, "Say that the change did not go through and nothing was changed yet. ");
    if (++this.changeTries >= CHANGE_TRIES) return this.giveUpChange();
    this.openForChange(meant.field, w.said);
    this.deps.record({ kind: "change_request", status: "reopened", ...whereIs(meant.field) });
    this.purpose = "The user wants to change this confirmed answer. It stays until a new one is confirmed.";
    this.lead = "Sorry, that change didn't go through, so nothing was changed yet.";
  }
  /** Keeps the wish and asks which answer it is about. Fewer possible answers than before is progress, not a failure. */
  private askWhich(said: string, since: number, turn: number, o: { ask: string; options: string[] }, first = "") {
    const before = this.wish?.options.length ?? 0;
    if (!(o.options.length > 0 && o.options.length < before) && ++this.changeTries >= CHANGE_TRIES) return this.giveUpChange();
    this.wish = { said, since, turn, asking: `${first}${o.ask}`, options: o.options };
    this.asides.add(turn);
    this.instead = this.wish.asking;
    this.deps.record({ kind: "change_request", status: "unclear" });
  }
  private openForChange(f: FieldView, said: string) {
    this.wish = null;
    this.focusKey = f.key;
    this.reopened = f.key;
    this.askForPart(f, said);
  }
  /** "Change my ZIP code": asks for that part only. */
  private askForPart(f: FieldView, said: string) {
    if (f.dataType !== "address") return;
    const c = this.collectorFor(f), part = c.named(normalizeWords(said));
    if (part) c.asking = part.key;
  }
  /**
   * The one confirmed answer these words are about, or what to ask. What the model named plays no part: not for the field, not for
   * the person, not for the entry, and not to choose between answers that fit equally well.
   */
  private intended(said: string): { field: FieldView; top: string[] } | { ask: string; options: string[]; top: string[] } {
    const people = this.peopleNamed(said).ids, primary = this.ix.people.find((p) => p.isPrimary)?.recordId;
    // "Lucia's coverage" is no question about the whole application.
    const about = fitsOf(this.ix, said).filter((x) => voiceSupport(x.field) === "voice" && (this.ix.personOf(x.field) !== null || people.every((id) => id === primary)));
    // Answers of somebody or something else that was named are out. Those that only lack a name stay: they keep it open.
    const possible = about.filter((x) => !this.namesAnotherThan(x.field, said, people));
    const best = possible.filter((x) => x.score === possible[0]!.score).map((x) => x.field), top = best.map((f) => f.key);
    const lacking = best.find((f) => this.wrongTarget(f, said) !== null);
    if (best.length === 1 && !lacking) return { field: best[0]!, top };
    if (best.length > 1 && best.length <= MOST_OPTIONS && !lacking) {
      const place = (f: FieldView) => (best.some((x) => x !== f && x.question === f.question) ? ` in "${this.ix.view.sections.find((s) => s.sectionId === f.sectionId)!.title}"` : "");
      return { ask: `Ask which one is meant, in this order: ${best.map((f, n) => `${ORDER[n]!}, "${f.question}"${place(f)}`).join("; ")}.`, options: top, top };
    }
    const unclear = lacking ?? (best.length === 0 ? about[0]?.field : undefined);
    return { ask: (unclear ? this.wrongTarget(unclear, said) : null) ?? "Ask which answer the user wants to change.", options: [], top };
  }
  /** The user named another person or another entry of the same list, and not this one. */
  private namesAnotherThan(f: FieldView, said: string, people: readonly string[]): boolean {
    const owner = this.ix.personOf(f), group = [...this.ix.groups.values()].find((g) => !g.isPeople && g.records.some((r) => r.recordId === f.address.recordId));
    if (owner && people.length > 0 && !people.includes(owner.recordId)) return true;
    return group !== undefined && !this.mentionsEntry(f, said) && group.records.some((r) => r.recordId !== f.address.recordId && r.fields[0] && this.mentionsEntry(r.fields[0], said));
  }
  private namesEntry(step: Extract<Step, { kind: "add" | "more" }>, said: string): boolean {
    if (step.group.isPeople) return this.namesAnother(said);
    return step.group.needsPerson && this.wantsToAdd(step, said) && readPeople(said, this.ix.people, this.ix.view.speakerIsPrimary).ids.length === 1;
  }
  /** A yes, "another", or a short reply to "who is it for?". A longer sentence about something else is not a request to add. */
  private wantsToAdd(step: Extract<Step, { kind: "add" | "more" }>, said: string): boolean {
    return readYesNo(said) === "yes" || this.mentionsMore(said) || (step.kind === "add" && normalizeWords(said).length <= 6 && !this.wantsCorrection(said));
  }
  /**
   * The user's last reply, also if a pause split it: "I need to change my pay
   * at Sample Bakery." - "It's 900 dollars." Only what was said since the
   * assistant was last heard to the end belongs together, and only clear words.
   */
  private lastReply(turns: readonly UtteranceTurn[]): string {
    const last = turns.at(-1);
    if (this.wish && !this.wish.asking && this.wish.turn === last?.userTurnSeq) return this.wish.said;
    const before = turns.at(-2);
    const together = last && before?.transcript && before.userTurnSeq > this.heardUpTo && !before.quality?.uncertain;
    return together ? `${before.transcript} ${last.transcript ?? ""}` : (last?.transcript ?? "");
  }
  private heardUpTo = -1;
  /** "Change Daniel's pay" is not an answer to the current question. */
  private wantsOther(said: string, step: Step): boolean {
    const w = normalizeWords(said);
    if (wantsChange(said) && !readPostpone(said).later) return step.kind !== "confirm" && step.kind !== "review";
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
        if (verdict.code === "NOT_READ_BACK" && this.asked.has(step.id)) this.confirmFailed(step);
        if (verdict.code === "APPLICATION_CHANGED") this.lead = "Something changed on screen, so I need to check once more.";
        return true;
      }
      // Said before the read-back was finished: it answers nothing, so the value is simply read once more.
      if (verdict.reason === "no_user_reply" && readPlainYesNo(last.transcript ?? "") !== "unclear") return true;
      if (verdict.code === "AFFIRMED") {
        await this.commitConfirmation(step, turnId, `reply:${last.userTurnSeq}`);
        return true;
      }
      if (step.kind === "confirm" && step.items && !last.quality?.uncertain) {
        const fixed = this.fixGroup(step, turns, last, verdict.code);
        if (fixed !== null) return fixed;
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
      // Neither a yes nor a no, nor a request or a new value: say why, and read it back again. That starts a
      // new attempt, so these words cannot spoil the next answer.
      if (verdict.code === "UNCERTAIN" && verdict.reason !== "no_user_reply" && !isRequest(last.transcript ?? "") && !(step.kind === "confirm" && step.items ? false : soundsLikeAnswer(this.groundingInput(step.field, step, turns.slice(-1))))) {
        if (!this.confirmFailed(step)) this.lead = last.quality?.uncertain ? UNCLEAR_LEAD : (NOT_A_YES[verdict.reason] ?? "I need a clear yes or no.");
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

  /** The answer proposed last, and in reply to which turn: a correction right after it is about it. */
  private lastProposed: { key: string; turn: number } | null = null;
  /** What people call a field: the words of its confirmation group ("first name"), else none. */
  private namesFor(f: FieldView): readonly string[] {
    return this.plan.batches.flatMap((b) => b.items).find((i) => i.field === f.address.fieldId)?.words.filter((w) => w.includes(" ")) ?? [];
  }
  private nameOf(f: FieldView): string {
    return `the ${this.plan.batches.flatMap((b) => b.items).find((i) => i.field === f.address.fieldId)?.label ?? "previous answer"}`;
  }
  /**
   * The user corrects the answer they gave just before, which is still waiting to be read back, while the next
   * question is open: "No, the spelling misses the starting S. It is S-H-W-E-T-A." Returns that answer, "which"
   * when the words name both, or null when the reply is about the open question. Only the same person's answer
   * from the last two turns; an explicit name for the open question ("my middle name") keeps it there.
   */
  private correctsEarlier(open: FieldView, said: string, last: UtteranceTurn): FieldView | "which" | null {
    const p = this.lastProposed, target = p ? this.ix.fields.get(p.key) : undefined;
    if (!p || !target?.pending || target.key === open.key || last.userTurnSeq - p.turn > 2 || last.quality?.uncertain) return null;
    if (this.ix.personOf(target)?.recordId !== this.ix.personOf(open)?.recordId || target.address.recordId !== open.address.recordId) return null;
    const w = ` ${normalizeWords(said).join(" ")} `;
    const names = (f: FieldView) => this.namesFor(f).some((x) => w.includes(` ${normalizeWords(x).join(" ")} `));
    const toEarlier = names(target), toOpen = names(open);
    if (toEarlier && toOpen) return "which";
    if (toOpen) return null;
    const cue = /\b(?:spelling|spelled|spell|misses|missing|miss|missed|wrong|incorrect|mistake|should be|i said|not right|left out|forgot|you wrote|you have it)\b/i.test(said);
    return toEarlier || cue ? target : null;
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
  private confirmationVerdict(step: Extract<Step, { kind: "confirm" | "review" }>, turns: readonly UtteranceTurn[], report = true): { code: "AFFIRMED" | "DENIED" | "UNCERTAIN" | "NOT_READ_BACK" | "APPLICATION_CHANGED"; reason: string } {
    const id = step.kind === "confirm" ? step.candidateId : `review:${step.field.key}`;
    const rb = this.readBacks.get(id);
    const decide = (code: "AFFIRMED" | "DENIED" | "UNCERTAIN" | "NOT_READ_BACK" | "APPLICATION_CHANGED", reason: string) => {
      const since = rb?.deliveredAtTurn ?? null;
      const seqs = turns.map((t) => t.userTurnSeq).filter((n) => since === null || n > since);
      if (report) this.deps.record({ kind: "confirmation", code, reason, version: this.revision, attempt: rb?.attempt ?? 0, candidates: id, turns: seqs.length ? `${seqs[0]}-${seqs.at(-1)}` : "none", retry: this.confirmTries.get(step.id) ?? 0, readBack: !rb ? "needed" : rb.deliveredAtTurn === null ? "interrupted" : "delivered", fieldId: step.field.address.fieldId, ...(step.field.address.recordId ? { recordId: step.field.address.recordId } : {}) });
      return { code, reason };
    };
    if (!rb || rb.key !== step.field.key || rb.deliveredAtTurn === null) return decide("NOT_READ_BACK", rb ? "not_delivered" : "never_read_back");
    if (rb.revision !== this.revision) return decide("APPLICATION_CHANGED", "revision");
    const display = step.kind === "confirm" ? step.display : step.previous;
    const d = evaluateEvidence({ kind: "utterances", turns: [...turns] }, rb.deliveredAtTurn, step.field.dataType === "boolean" || (step.kind === "confirm" && step.items) ? undefined : speakable(step.field, display), this.sentenceOf(step));
    // "Yes, I do" to "You do want coverage, is that right?" is a yes; the general rule only knows "yes, that's right".
    const after = turns.filter((t) => t.userTurnSeq > rb.deliveredAtTurn!);
    if (d.verdict === "uncertain" && d.reason === "extra_content" && step.field.dataType === "boolean" && display === "Yes" && after.every((t) => !t.quality?.uncertain) && readPlainYesNo(after.map((t) => t.transcript).join(" ")) === "yes") return decide("AFFIRMED", "affirmative_statement");
    return decide(d.verdict === "affirmative" ? "AFFIRMED" : d.verdict === "negative" ? "DENIED" : "UNCERTAIN", d.reason);
  }

  /** What was read back, to recognize "yes, she is my daughter" as a yes to it. */
  private sentenceOf(step: Extract<Step, { kind: "confirm" | "review" }>): string {
    const { who, others } = ownerOf(this.ix, step.field);
    const names = this.ix.people.map((p) => p.label);
    return step.kind === "confirm" && step.items ? buildGroupReadBack(step.items, names, who, others).sentence : buildReadBack(step.field, step.kind === "confirm" ? step.display : step.previous, names, who, others).sentence;
  }
  /** One more read-back without a yes or no. Too many: the answer stays a candidate and is left to be confirmed on screen. */
  private confirmFailed(step: Extract<Step, { kind: "confirm" | "review" }>): boolean {
    const n = (this.confirmTries.get(step.id) ?? 0) + 1;
    this.confirmTries.set(step.id, n);
    if (n < CONFIRM_TRIES) return false;
    for (const f of step.kind === "confirm" && step.items ? step.items.map((i) => i.field) : [step.field]) {
      this.onScreen.add(f.key);
      this.deps.record({ kind: "question", status: "left_for_screen", code: step.kind, reason: "not_confirmed", retry: n, ...whereIs(f) });
    }
    this.focusKey = null;
    this.editing = null;
    this.notes.push("Say kindly that this answer was kept but is not confirmed, and that there is a button on the page to confirm it. Then go on.");
    return true;
  }

  /**
   * "No, the last name is Exampel", "it's every week", "the amount is wrong":
   * opens only that answer of the group; the others stay as they are. True:
   * handled, the next reply asks. False: the new value is in these words, so
   * the model records it now. Null: this is about nothing in the group.
   */
  private fixGroup(step: Extract<Step, { kind: "confirm" }>, turns: readonly UtteranceTurn[], last: UtteranceTurn, verdict: string): boolean | null {
    const said = last.transcript ?? "";
    const w = ` ${normalizeWords(said).join(" ")} `;
    const items = step.items!;
    const answers = (i: ConfirmItem) => soundsLikeAnswer(this.groundingInput(i.field, { id: `answer:${i.field.key}`, kind: "answer", field: i.field }, turns.slice(-1)));
    const named = items.filter((i) => i.words.some((x) => w.includes(` ${x} `)));
    const valued = items.filter((i) => i.field.dataType !== "person_name" && answers(i));
    const both = named.filter((i) => valued.includes(i));
    const hits = named.length === 1 ? named : both.length === 1 ? both : named.length === 0 ? valued : [];
    if (hits.length === 1) {
      const target = hits[0]!;
      this.editing = target.field.key;
      this.focusKey = target.field.key;
      this.readBacks.delete(step.candidateId);
      if (answers(target)) return false;
      this.lead = "Sorry about that.";
      return true;
    }
    if (verdict !== "DENIED") return null;
    this.readBacks.delete(step.candidateId);
    if (this.confirmFailed(step)) return true;
    const labels = items.map((i) => (i.field.dataType === "enum" ? "how often" : `the ${i.label.replace(/^an? /, "").replace(/ of$/, "")}`));
    this.ask = `Which one is wrong: ${labels.slice(0, -1).join(", ")} or ${labels.at(-1)!}?`;
    this.lead = "Sorry about that.";
    return true;
  }

  private async commitConfirmation(step: Extract<Step, { kind: "confirm" | "review" }>, turnId: string, action: string) {
    if (step.kind === "confirm" && step.items) return this.commitGroup(step.items, turnId, action);
    const f = step.field;
    const r = await this.run(step.kind === "confirm" ? { type: "confirm", address: f.address, candidateId: step.candidateId } : { type: "reaffirm", address: f.address }, `${action}:confirm`, turnId);
    if (r.ok) this.settled(f, step.kind === "confirm" ? step.display : step.previous);
    else this.reportRefusal(r.code);
    return r;
  }
  /** An answer was confirmed and saved: nothing about it is open any more. */
  private settled(f: FieldView, display: string) {
    if (this.focusKey === f.key) this.focusKey = null;
    if (this.reopened === f.key) this.reopened = null;
    this.failures.delete(f.key);
    this.collectors.delete(f.key);
    this.alone.delete(f.key);
    this.changeTries = 0;
    this.notes.unshift(`CONFIRMED and saved: ${speakable(f, display)}.`);
  }
  /**
   * Streamlined yes/no (policy.ts): the user's clear yes or no to this very question, as it was asked,
   * is its own confirmation. Not for a correction, an answer being checked again, or doubtful words.
   */
  private confirmsItself(f: FieldView, step: Step, turns: readonly UtteranceTurn[]): boolean {
    const last = turns.at(-1);
    return answerConfirms(this.plan, f.address.fieldId, f.dataType) && step.kind === "answer" && step.field.key === f.key && f.confirmed === null && f.previous === null
      && this.reopened !== f.key && this.wish === null && !!last && !last.quality?.uncertain && yesFromPhrases({ phrases: this.deps.phrases[f.address.fieldId] ?? {} }, last.transcript ?? "") !== "unclear";
  }

  /**
   * Each answer is saved by its own command, so a group can be saved in part.
   * That is safe because every answer has its own evidence, and it stops at the
   * first doubt: what is left stays pending and is read back again. Only what
   * the database took is called confirmed (TASK-INT-001).
   */
  private async commitGroup(items: readonly ConfirmItem[], turnId: string, action: string): Promise<{ ok: true; replayed: boolean } | { ok: false; code: string }> {
    const saved: string[] = [];
    let stopped: string | null = null;
    let replayed = true;
    /** The revision the user's yes is about, plus this group's own commands. */
    let known = this.revision;
    const report = () => this.deps.record({ kind: "group", status: !stopped ? "complete" : saved.length ? "partial" : "refused", ...(stopped ? { code: stopped } : {}), candidates: items.map((i) => i.candidateId).join("+"), saved: saved.length, count: items.length, version: this.revision, fieldId: items[0]!.field.address.fieldId, ...(items[0]!.field.address.recordId ? { recordId: items[0]!.field.address.recordId } : {}) });
    for (const i of items) {
      // Changed in the meantime, or somebody changed anything else while the last outcome was being found out:
      // the read-back was about another state.
      if (this.revision > known || this.ix.fields.get(i.field.key)?.pending?.candidateId !== i.candidateId) {
        stopped = "APPLICATION_CHANGED";
        break;
      }
      const before = this.revision;
      let r: Awaited<ReturnType<ApplicationConversation["run"]>>;
      try {
        r = await this.run({ type: "confirm", address: i.field.address, candidateId: i.candidateId }, `${action}:confirm:${i.candidateId}`, turnId);
      } catch (e) {
        stopped = "ACCESS_ENDED";
        report();
        throw e;
      }
      if (!r.ok) {
        stopped = r.code;
        break;
      }
      known = before + 1;
      replayed &&= r.replayed;
      saved.push(speakable(i.field, i.display));
      this.failures.delete(i.field.key);
    }
    this.focusKey = null;
    report();
    // While it is not known what was saved, nothing is called saved.
    if (saved.length && stopped !== "UNCLEAR") this.notes.unshift(`CONFIRMED and saved: ${saved.join("; ")}.`);
    if (!stopped) return { ok: true, replayed };
    if (stopped === "UNCLEAR" || stopped === "NOT_SAVED" || saved.length === 0) this.reportRefusal(stopped === "APPLICATION_CHANGED" ? "STALE_REVISION" : stopped);
    else this.notes.push("The rest was not confirmed and is read back again.");
    return { ok: false, code: stopped };
  }

  // -------------------------------------------------------------------------
  // Addresses, part by part

  private collectorFor(f: FieldView): PartsCollector {
    let c = this.collectors.get(f.key);
    if (!c) {
      const seed = f.pending?.display ?? f.confirmed ?? null;
      c = new PartsCollector(ADDRESS_PARTS, seed ? partsFromDisplay(seed) : {});
      this.collectors.set(f.key, c);
      this.deps.record({ kind: "structured", status: "started", parts: c.completion(), ...whereIs(f) });
    }
    return c;
  }
  /** An answer in parts that is not finished by voice. */
  private partsLeft(f: FieldView, status: "deferred" | "declined" | "left_for_screen") {
    const c = this.collectors.get(f.key);
    if (c) this.deps.record({ kind: "structured", status, parts: c.completion(), ...whereIs(f) });
  }
  /** Parts whose own words were heard badly are not taken. */
  private withoutDoubt(reading: Reading, t: UtteranceTurn): Reading {
    if (!t.quality?.uncertain) return reading;
    return Object.fromEntries(Object.entries(reading).map(([k, v]) => [k, "value" in v && doubtfulIn(t, k === "state" ? null : v.value) ? { problem: `I'm not sure I heard ${ADDRESS_PARTS.find((d) => d.key === k)!.name} right.` } : v]));
  }

  /** Corrections of a read-back, and answers to a question about one part. True if the turn was completely handled. */
  private async actOnAddress(step: Step, turns: readonly UtteranceTurn[], last: UtteranceTurn): Promise<boolean> {
    if (!("field" in step) || step.field.dataType !== "address" || step.kind === "review") return false;
    const f = step.field;
    const said = last.transcript ?? "";
    const turnId = `turn_${last.userTurnSeq}`;
    if (step.kind === "confirm") {
      const c = this.collectorFor(f);
      const reading = this.withoutDoubt(readAddress(said, null), last);
      const different = Object.entries(reading).some(([k, v]) => "problem" in v || (v.value ?? null) !== (c.parts.get(k)?.value ?? null));
      const verdict = this.confirmationVerdict(step, turns, false).code;
      if (different && !said.includes("?")) {
        this.readBacks.delete(step.candidateId);
        await this.takeParts(f, c, reading, last, turnId, `reply:${last.userTurnSeq}`);
        return true;
      }
      const named = c.named(normalizeWords(said));
      if (last.quality?.uncertain || (verdict !== "DENIED" && !(named && this.wantsCorrection(said)))) return false;
      this.readBacks.delete(step.candidateId);
      if (this.countFailure(f) >= FAILURES_BEFORE_SCREEN) return true;
      c.asking = named?.key ?? "which";
      this.deps.record({ kind: "structured", status: "reopened", parts: c.completion(), asked: c.asking, ...whereIs(f) });
      this.editing = f.key;
      this.purpose = "The user said the value is not right, so ask what the right answer is.";
      this.lead = "Sorry about that.";
      return true;
    }
    const c = this.collectors.get(f.key);
    if (!c?.asking || isRequest(said.replace(/^\s*(?:what|sorry)\b[,.]?/i, "")) || said.includes("?")) return false;
    const p = readPostpone(said);
    if (p.later || (p.blank && c.asking !== "unit")) return false;
    const reading = this.withoutDoubt(readAddress(this.unread(c, step, turns)?.transcript ?? said, c.asking === "which" ? null : c.asking), last);
    if (c.asking === "which" && Object.keys(reading).length === 0) {
      const named = c.named(normalizeWords(said));
      if (named) c.asking = named.key;
      else this.lead = this.partFailed(f, c, "which", "I didn't get which part.");
      return true;
    }
    // "43" ... "004": an answer split by a pause.
    const previous = turns.at(-2);
    const askedAt = this.asked.get(step.id)?.first ?? last.userTurnSeq - 1;
    if (c.asking !== "which" && !(reading[c.asking] && "value" in reading[c.asking]!) && previous && previous.userTurnSeq > askedAt && !previous.quality?.uncertain && !last.quality?.uncertain) {
      const together = readAddress(`${previous.transcript} ${said}`, c.asking)[c.asking];
      if (together && "value" in together) reading[c.asking] = together;
    }
    await this.takeParts(f, c, reading, last, turnId, `reply:${last.userTurnSeq}`);
    return true;
  }
  /** Everything said since the question that no part was taken from yet: a pause can split one answer into two turns. */
  private unread(c: PartsCollector, step: Step, turns: readonly UtteranceTurn[]): UtteranceTurn | null {
    const last = turns.at(-1);
    if (!last?.transcript) return null;
    const first = this.asked.get(step.id)?.first ?? last.userTurnSeq - 1;
    const open = turns.filter((t) => t === last || (t.userTurnSeq > Math.max(first, c.readUpTo) && t.transcript && !t.quality?.uncertain && !this.asides.has(t.userTurnSeq) && otherThanAddress(t.transcript) === null));
    return open.length < 2 ? last : { ...last, transcript: open.map((t) => t.transcript!.replace(/[.]\s*$/, "")).join(" ") };
  }
  /** Returns what to say before asking again. After several tries the question is left for the screen. */
  private partFailed(f: FieldView, c: PartsCollector, key: string, why: string): string | null {
    const n = c.fail(key);
    if (n >= FAILURES_BEFORE_SCREEN) {
      this.leaveForScreen(f);
      return null;
    }
    return `${why}${n >= FAILURES_BEFORE_OFFER ? OFFER : ""}`;
  }
  /** Adds what was heard, then asks for the next missing part or, once complete, records the whole address as a candidate. */
  private async takeParts(f: FieldView, c: PartsCollector, reading: Reading, last: UtteranceTurn, turnId: string, action: string): Promise<ToolOutcome> {
    const asked = c.asking;
    c.readUpTo = last.userTurnSeq;
    // "Neal Street, Ohio" ... "101": the street waits for its number, and the number completes it.
    const street = reading.street && "value" in reading.street ? reading.street.value : null, house = reading.house && "value" in reading.house ? reading.house.value : null;
    if (street) c.street = street;
    if (house && c.street && !reading.line1) reading.line1 = { value: `${house} ${c.street}` };
    if (reading.line1 && "value" in reading.line1) c.street = null;
    const had = new Set([...c.parts.keys()]);
    const { changed, problem } = c.apply(reading, last.userTurnSeq);
    if (changed.length) this.failures.delete(f.key);
    // A part that was just said but not understood is open, also if an older value is still there: that one may be wrong.
    const open = problem ? c.def(problem.key) : c.missing();
    const complete = () => this.onScreen.has(f.key) || this.deps.record({ kind: "structured", status: open ? "collecting" : "complete", parts: c.completion(), retry: open ? (c.failures.get(open.key) ?? 0) : 0, ...(open ? { asked: open.key } : {}), ...names("accepted", changed.filter((k) => !had.has(k))), ...names("corrected", changed.filter((k) => had.has(k))), ...names("unclear", problem ? [problem.key] : []), ...whereIs(f) });
    if (open) {
      // A part that was read back wrong and could not be understood must not stay in the old candidate.
      if (f.pending) this.editing = f.key;
      const again = asked === open.key || problem?.key === open.key;
      c.asking = open.key;
      this.purpose = `Nothing is confirmed yet. Only ${open.name} is missing or unclear.`;
      this.lead = again ? this.partFailed(f, c, open.key, problem?.say ?? `I didn't get ${open.name}.`) : "Okay.";
      complete();
      return this.refused("PART_MISSING", `Ask only for ${open.name}.`);
    }
    c.asking = null;
    complete();
    const r = await this.run({ type: "propose", address: f.address, raw: c.value() }, `${action}:propose`, turnId);
    if (!r.ok) {
      if (r.code === "UNCLEAR" || r.code === "NOT_SAVED" || r.code === "STALE_REVISION") this.reportRefusal(r.code);
      else this.lead = "Sorry, that address can't be used as it is.";
      return this.refused(r.code, "Follow the new context.");
    }
    this.editing = null;
    this.focusKey = f.key;
    return { ok: true, code: null, replayed: r.replayed, output: { ok: true, status: "pending, not confirmed", question: f.key, candidate_id: r.candidateId, revision: this.revision } };
  }
  /** The model's reading of a whole address, checked part by part against the user's own words. */
  private async proposeAddress(f: FieldView, step: Step, value: unknown, turns: readonly UtteranceTurn[], action: string, turnId: string): Promise<ToolOutcome> {
    const c = this.collectorFor(f);
    const last = this.unread(c, step, turns);
    if (!last?.transcript) return this.askAgain(f, "TRANSCRIPT_UNCERTAIN", "Ask for the address again.");
    const p = readPostpone(last.transcript);
    if (p.later || p.blank) return this.setAside(f, p.blank && !f.required ? "declined" : "deferred", action, turnId);
    const other = otherThanAddress(last.transcript), reading = readAddress(last.transcript, c.asking === "which" ? null : c.asking);
    if (other && Object.keys(reading).length === 0) return this.wrongKind(f, other, "Ask for the address again.");
    const given = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    for (const d of ADDRESS_PARTS) {
      const v = given[d.key];
      if (typeof v !== "string" || !v.trim() || d.key === "zip" || d.key === "state") continue;
      const mine = reading[d.key];
      const theirs = v.trim().replace(/\s+county$/i, "");
      if (!mine) {
        // The server did not find this part by itself, but every word of it was said, and it can be one.
        // A city is never taken from the name of a street ("Neal" of "Neal Street"), and a street line needs its house number.
        const possible = !other && [null, "address"].includes(kindOf(theirs)) && (d.key !== "city" || !wantsChange(last.transcript) || NAMES_A_PART.test(last.transcript)) && !(d.key === "city" && partOfStreet(last.transcript, theirs)) && !(d.key === "line1" && !/\d/.test(theirs));
        if (possible && heardTogether(last.transcript, theirs)) reading[d.key] = { value: theirs };
      } else if ("value" in mine && mine.value !== null && (d.key === "line1" || d.key === "city") && !sameWords(mine.value, theirs)) reading[d.key] = { problem: `I'm not sure I heard ${d.name} right.` };
    }
    const checked = this.withoutDoubt(reading, last);
    if (Object.keys(checked).length === 0) return this.askAgain(f, "NOT_WHAT_WAS_SAID", "Ask for the address again.");
    this.deps.record({ kind: "grounding", code: Object.values(checked).some((x) => "problem" in x) ? "PART_MISSING" : "GROUNDED", status: "address", fieldId: f.address.fieldId, ...(f.address.recordId ? { recordId: f.address.recordId } : {}) });
    return this.takeParts(f, c, checked, last, turnId, action);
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
    if (!other && f.dataType === "address") return this.proposeAddress(f, step, value, turns, action, turnId);
    const whole = this.spelled?.key === f.key ? this.spelled : null;
    const g = other ? ({ ok: false, code: "WRONG_PERSON", ask: `The user spoke about somebody else. Say that this question is about ${other}, and ask it again.` } as const) : ground({ ...this.groundingInput(f, step, turns), value });
    // Used once, whatever came of it.
    if (whole) { this.spelled = null; this.spelling = null; }
    this.deps.record({ kind: "grounding", code: g.ok ? "GROUNDED" : g.code, status: f.dataType, fieldId: f.address.fieldId, ...(f.address.recordId ? { recordId: f.address.recordId } : {}) });
    if (!g.ok) {
      if ("amount" in g && g.amount !== undefined) {
        this.amount = { key: f.key, amount: g.amount, basisAskedAt: null };
        this.asksBasis = true;
      }
      if (g.code === "NET_PAY") this.amount = null;
      // The user does not want to answer now: do that, instead of sending the model back to find another tool.
      if (g.code === "USER_POSTPONED") return this.setAside(f, readPostpone(turns.at(-1)?.transcript ?? "").blank && !f.required ? "declined" : "deferred", action, turnId);
      // A spelling that did not hold up is spelled again as a whole, so that no old letter stays in it.
      if (whole && g.code === "SPELLING_UNCERTAIN") return this.askAgain(f, g.code, `${g.ask} Then ask the user to spell the name again, one letter at a time.`, `I'm not sure about ${/letters? [\d, ]+|the rest of the spelling|the last \w+ letters/.exec(g.ask)?.[0] ?? "the spelling"}.`);
      // Exactly what is missing is asked, in a given sentence, so the model does not make up a check of its own.
      if ("question" in g && g.question) {
        this.ask = g.question;
        return this.askAgain(f, g.code, g.ask, "");
      }
      return this.askAgain(f, g.code, g.ask, "lead" in g ? g.lead : undefined);
    }
    const r = await this.run({ type: "propose", address: f.address, raw: g.raw }, `${action}:propose`, turnId);
    if (!r.ok) {
      if (r.code === "UNCLEAR" || r.code === "NOT_SAVED" || r.code === "STALE_REVISION") this.reportRefusal(r.code);
      else if ("needsClarification" in r && r.needsClarification && isClarificationReason(r.code) && f.confirmed === null && f.previous === null) await this.run({ type: "clarify", address: f.address, reason: r.code }, `${action}:clarify`, turnId);
      return r.code === "UNCLEAR" || r.code === "NOT_SAVED" || r.code === "STALE_REVISION" ? this.refused(r.code, "Follow the new context.") : this.askAgain(f, r.code, REFUSED[r.code] ?? "Say the answer can't be used as it is and ask the question again.");
    }
    this.amount = null;
    if (r.candidateId && this.confirmsItself(f, step, turns)) {
      const display = this.ix.fields.get(f.key)?.pending?.display ?? "";
      const c = await this.run({ type: "confirm", address: f.address, candidateId: r.candidateId }, `${action}:confirm`, turnId);
      if (c.ok) {
        this.deps.record({ kind: "confirmation", code: "AFFIRMED", reason: "answer_itself", version: this.revision, attempt: 0, candidates: r.candidateId, turns: `${turns.at(-1)!.userTurnSeq}-${turns.at(-1)!.userTurnSeq}`, retry: 0, readBack: "not_needed", ...whereIs(f) });
        this.settled(f, display);
        return { ok: true, code: null, replayed: r.replayed && c.replayed, output: { ok: true, status: "confirmed and saved", question: f.key, revision: this.revision, next: "Follow the new context." } };
      }
      // Not saved as confirmed: it stays a candidate and is read back as usual.
      if (c.code === "UNCLEAR" || c.code === "NOT_SAVED") {
        this.reportRefusal(c.code);
        return this.refused(c.code, "Follow the new context.");
      }
    }
    // An answer for the review stays a candidate for now; the conversation goes on with the next question.
    this.focusKey = policyOf(this.plan, f.address.fieldId) === "confirm_on_review" ? null : f.key;
    // Doubtful words and changes of a confirmed answer are never confirmed together with others.
    if (turns.at(-1)?.quality?.uncertain || f.confirmed !== null) this.alone.add(f.key);
    if (this.editing === f.key) this.editing = null;
    if (this.step.kind === "answer") this.notes.push("Noted as a candidate, not confirmed yet. It is read back together with the next answer.");
    this.lastProposed = { key: f.key, turn: turns.at(-1)?.userTurnSeq ?? 0 };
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
  private wrongKind(f: FieldView, kind: Parameters<typeof soundedLike>[0], ask: string): ToolOutcome {
    const like = soundedLike(kind);
    return this.askAgain(f, "WRONG_KIND", ask, like ? `${like}.` : undefined);
  }
  private askAgain(f: FieldView, code: string, ask: string, say?: string): ToolOutcome {
    // Asking for a missing part is normal, up to a point.
    const part = ["BASIS_MISSING", "PART_MISSING", "DATE_INCOMPLETE"].includes(code);
    const parts = (this.missingParts.get(f.key) ?? 0) + (part ? 1 : 0);
    this.missingParts.set(f.key, parts);
    const counted = !part || parts > MISSING_PARTS_ALLOWED;
    const n = counted ? this.countFailure(f) : 0;
    const lead = say ?? LEADS[code];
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
    if (n >= FAILURES_BEFORE_SCREEN) this.leaveForScreen(f);
    return n;
  }
  private leaveForScreen(f: FieldView) {
    this.deps.record({ kind: "question", status: "left_for_screen", code: "answer", reason: "not_understood", ...whereIs(f) });
    this.partsLeft(f, "left_for_screen");
    this.onScreen.add(f.key);
    this.focusKey = null;
    this.editing = null;
    this.notes.push(`"${f.question}" could not be understood after several tries. Say kindly that it can be answered on screen at any time, then go on.`);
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
    this.partsLeft(f, as);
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

  /**
   * The person confirmed that the contact person is the one listed first (Person 1), and the contact's name
   * was confirmed in Step 1: Person 1's name is the same answer, so it is filled from there and not asked
   * again. Deterministic, only into empty fields of the record tagged Person 1, never between other people.
   * Each value is proposed and confirmed by its own command; the provenance names the answer it came from.
   * Idempotent: called again, it finds nothing to do.
   */
  private async reuseKnown(): Promise<void> {
    const same = this.deps.sameAnswers;
    const p1 = this.ix.people.find((p) => p.isPrimary);
    if (!same || !p1 || this.ix.fields.get(same.when)?.confirmed !== "Yes") return;
    const filled: string[] = [];
    for (const [fromId, toId] of Object.entries(same.from)) {
      const from = this.ix.fields.get(fromId), to = this.ix.fields.get(`${p1.recordId}/${toId}`);
      if (!from || !to || to.state !== "unanswered" || to.pending || to.confirmed !== null || to.previous !== null) continue;
      // The provenance points to the answer it came from: "copy_applicant_first_name_r8".
      const evidence = `copy_${from.key.replace(/[^A-Za-z0-9_-]/g, "_")}_r${this.revision}`.slice(0, 64), action = `reuse:${to.key}:${from.key}`;
      let ok = false;
      if (from.confirmed !== null) {
        const p = await this.run({ type: "propose", address: to.address, raw: from.confirmed }, `${action}:propose`, evidence);
        if (!p.ok || !p.candidateId) continue;
        ok = (await this.run({ type: "confirm", address: to.address, candidateId: p.candidateId }, `${action}:confirm`, evidence)).ok;
      } else if (from.state === "declined" && !to.required) {
        // "No middle name" for the contact is "no middle name" for the same person.
        ok = (await this.run({ type: "set_aside", address: to.address, as: "declined" }, `${action}:declined`, evidence)).ok;
      }
      if (!ok) continue;
      filled.push(to.key);
      this.deps.record({ kind: "question", status: "reused", code: "answer", ...whereIs(to) });
    }
    if (filled.length) this.notes.push(`${p1.label} is the contact person, so the name given earlier was used for ${p1.label === "Person 1" ? "the person listed first" : p1.label}. Nothing to ask about it.`);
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
    if (g.isPeople) await this.reuseKnown();
    return { recordId: r.recordId! };
  }

  // -------------------------------------------------------------------------
  // Tools

  async execute(call: ToolCall): Promise<ToolOutcome> {
    const fingerprint = `${call.name}\n${typeof call.rawArguments === "string" ? call.rawArguments : JSON.stringify(call.rawArguments)}`;
    const earlier = this.outputs.get(call.callId);
    if (earlier) return earlier.fingerprint === fingerprint ? { ...earlier.outcome, replayed: true } : this.refused("CALL_ID_REUSED", "This call was already used for something else. Nothing was done.");
    const outcome = await this.perform(call);
    if (call.name === "correct_answer" && !outcome.ok && !call.stale) this.keepWish(call, outcome.code);
    this.outputs.set(call.callId, { fingerprint, outcome });
    if (this.outputs.size > 100) this.outputs.delete(this.outputs.keys().next().value as string);
    return outcome;
  }

  /** A change that the tool call did not carry out. The next reply is about it (see `continue`). */
  private keepWish(call: ToolCall, code: string | null) {
    const turn = call.turns.at(-1)?.userTurnSeq ?? 0;
    if (code === "TRANSCRIPT_UNCERTAIN") {
      // Words that were heard badly must not choose an answer. The user is asked for the whole request again.
      this.wish = { said: "", since: turn, turn, asking: `Say exactly: "${UNCLEAR_LEAD} Could you say that again?" Then stop and wait.`, options: [] };
      this.lead = null;
      this.instead = this.wish.asking;
      return;
    }
    if (!["INVALID_ARGUMENTS", "NOT_A_CONFIRMED_ANSWER", "APPLICATION_CHANGED"].includes(code ?? "")) return;
    const said = this.lastReply(call.turns);
    if (!this.wish && (wantsChange(said) || /\b(?:wrong|incorrect|mistake)\b/i.test(said))) {
      this.wish = { said, since: turn, turn, asking: null, options: [] };
      this.asides.add(turn);
    }
  }
  /** Nothing was done. The user hears that, and how the arguments failed is recorded: names and kinds of faults only. */
  private invalidArguments(call: ToolCall, name: ApplicationToolName, raw: unknown, fields: readonly PropertyKey[]): ToolOutcome {
    const given = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    const known = Object.keys(APPLICATION_TOOLS[name].input.shape);
    const faults = !given ? ["all:unreadable"] : [...known.filter((k) => fields.includes(k)).map((k) => `${k}:${given[k] == null ? "missing" : "wrong_format"}`), ...(Object.keys(given).some((k) => !known.includes(k)) ? ["other:not_allowed"] : [])];
    this.deps.record({ kind: "tool_arguments", code: name, parts: faults.join(" ") });
    if (!call.stale && name !== "correct_answer") this.lead = "Sorry, I didn't get that.";
    return this.refused("INVALID_ARGUMENTS", given ? "The arguments did not fit. Nothing was done." : "The arguments were not readable. Nothing was done.");
  }

  private async perform(call: ToolCall): Promise<ToolOutcome> {
    if (!isApplicationTool(call.name)) return this.refused("UNKNOWN_TOOL", "That is not possible here. Removing entries, signing and sending are done on screen or by hand.");
    let raw = call.rawArguments;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw || "{}");
      } catch {
        return this.invalidArguments(call, call.name, null, []);
      }
    }
    const parsed = APPLICATION_TOOLS[call.name].input.safeParse(raw);
    if (!parsed.success) return this.invalidArguments(call, call.name, raw, parsed.error.issues.map((i) => i.path[0]!));
    if (call.stale) return this.refused("STALE_TURN", "The user said something newer. Nothing was done; respond to their latest words.");
    this.chain++;
    const context = this.revision;
    if (await this.refresh()) return this.refused("APPLICATION_CHANGED", `The application changed (revision ${context} to ${this.revision}). Nothing was done. Follow the new context.`);

    const last = call.turns.at(-1);
    const turnId = `turn_${last?.userTurnSeq ?? 0}`;
    const step = this.step;
    const args = parsed.data as Record<string, unknown>;
    if (last?.quality?.uncertain && doubtfulIn(last, null) && this.needsClearWords(call.name, args, last)) {
      this.deps.record({ kind: "uncertain_speech_ignored", code: call.name });
      this.lead = UNCLEAR_LEAD;
      return this.refused("TRANSCRIPT_UNCERTAIN", "It is not sure what the user said. Nothing was changed. Follow the new context.");
    }
    // What the user said is a wish to change another answer, so it is nothing that these could record.
    if (this.wish && !this.wish.asking && this.wish.turn === last?.userTurnSeq && !["correct_answer", "get_current_question", "get_application_summary"].includes(call.name)) return this.refused("NOT_WHAT_WAS_SAID", "The user asked to change an earlier answer. Nothing was done. Follow the new context.");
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
      if (v.code === "DENIED") this.instead = `The user said it is not right. Ask what the right answer is to: "${step.field.question}"`;
      else if (v.code === "UNCERTAIN") this.lead = NOT_A_YES[v.reason] ?? "I need a clear yes or no.";
      return this.refused(`CONFIRMATION_${v.code}`, "The user's own words do not confirm this. Nothing was confirmed.");
    }
    const r = await this.commitConfirmation(step, turnId, call.callId);
    return r.ok ? { ok: true, code: null, replayed: r.replayed, output: { ok: true, status: "confirmed and saved", question: step.field.key, revision: this.revision } } : this.refused(r.code, step.kind === "confirm" && step.items ? "Not everything was confirmed. Follow the new context." : "Nothing was confirmed. Follow the new context.");
  }

  private async correct(key: string, value: unknown, call: ToolCall, turnId: string): Promise<ToolOutcome> {
    const f = this.ix.fields.get(key);
    if (!f || f.confirmed === null) return this.refused("NOT_A_CONFIRMED_ANSWER", "That is not a confirmed answer. Use the references in the context.");
    if (voiceSupport(f) !== "voice") {
      this.wish = null;
      this.lead = "That answer can only be changed on screen.";
      return this.refused("NEEDS_SCREEN", "This one can only be changed on screen.");
    }
    const said = this.lastReply(call.turns), turn = call.turns.at(-1)?.userTurnSeq ?? 0, since = this.wish?.since ?? turn;
    // "Change it to 950" while this very answer is being asked for needs no more words, unless they name another person or entry.
    const open = this.step, asked = open.kind === "answer" && open.field.key === key && this.reopened === key, named = this.peopleNamed(said);
    const problem = this.wrongTarget(f, asked && named.ids.length === 0 && !named.unknown ? `${said} ${this.ix.personOf(f)?.label ?? ""} ${f.address.recordId && !this.ix.people.some((p) => p.recordId === f.address.recordId) ? this.entryName(f) : ""}` : said);
    if (problem) {
      this.askWhich(said, since, turn, { ask: problem, options: [] });
      return this.refused("PERSON_UNCLEAR", "It is not clear which answer is meant. Nothing was changed.");
    }
    // The reference is only a suggestion: the user's words have to mean this answer and no other.
    const meant = this.intended(said);
    if (!("field" in meant && meant.field.key === key) && !(asked && (meant.top.length === 0 || meant.top.includes(key)))) {
      // Their words mean another answer: the next reply opens that one (see `continue`).
      if ("field" in meant) this.wish = { said, since, turn, asking: null, options: [] };
      else this.askWhich(said, since, turn, meant);
      return this.refused("TARGET_UNCLEAR", "The user's words do not say that this is the answer to change. Nothing was changed. Follow the new context.");
    }
    // From here on the conversation is about this answer, also if the new value was not clear yet.
    this.wish = null;
    this.changeTries = 0;
    this.focusKey = key;
    this.reopened = key;
    const step: Step = { id: `answer:${key}`, kind: "answer", field: f };
    const latest = call.turns.slice(-1);
    if (f.dataType === "address" && Object.keys(readAddress(latest[0]?.transcript ?? "", null)).length === 0) {
      this.askForPart(f, said);
      this.lead = "Sure.";
      return { ok: true, code: null, replayed: false, output: { ok: true, status: "Nothing changed yet. Ask for the new answer.", revision: this.revision } };
    }
    if (f.dataType === "address") return this.proposeAddress(f, step, value, call.turns, call.callId, turnId);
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
    return entryNameOf(this.ix, f.address.recordId) ?? `number ${r?.number ?? 1}`;
  }
  /** "Sample Bakery number 2" needs the name somewhere and the number. */
  private mentionsEntry(f: FieldView, said: string): boolean {
    const w = plainWords(said).map((x) => DIGITS[x] ?? x), [name, number] = this.entryName(f).split(/ ?\bnumber (?=\d+$)/);
    return (!name || mentions(w, name)) && (number === undefined || mentions(w, `number ${number}`));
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
      if (kindOf(said) !== null) return this.refused("NOT_WHAT_WAS_SAID", "The user named nobody. Nothing was added. Ask who should be added.");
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
      readBack: context.readBack, expects: context.expects, context, said: false, asked: null, gapAsk: this.draft.gapAsk ?? false,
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
    const partly = !this.wish?.asking && r.expects === "request" && r.step.kind === "answer" && r.step.field.dataType !== "boolean" && asksForSomething(transcript);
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
    if (outcome === "delivered") this.heardUpTo = currentTurn;
    if (outcome === "delivered" && r?.gapAsk) this.spelling?.gapAskHeard(currentTurn);
    this.cutOff = outcome === "interrupted";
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
    } else if (r.said) this.readBacks.set(r.readBackId, { key: r.step.field.key, id: r.readBackId, attempt: ++this.attempts, revision: r.revision, deliveredAtTurn: currentTurn });
    if (outcome === "interrupted" || r.said) this.deps.record({ kind: "read_back", status: outcome, version: r.revision, fieldId: r.step.field.address.fieldId, ...(r.step.field.address.recordId ? { recordId: r.step.field.address.recordId } : {}) });
    return outcome === "interrupted" || r.said;
  }

  // -------------------------------------------------------------------------
  // For tools and the page

  private describeStep(step: Step): Record<string, unknown> {
    const c = buildContext({ ix: this.ix, registry: this.deps.registry, step, readBackState: "needed", notes: [], instead: null, lead: null, purpose: null, ask: null, plan: this.plan, tools: this.toolsFor(step, ""), onScreen: this.onScreen, correcting: null, opening: null, acts: true });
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
      for_the_screen: screenOnly(this.ix, this.onScreen, this.plan).length, note: "Not finished and not submitted. Signatures and some parts are completed by hand.",
    };
  }

  /** What the page shows. The values come from the page's own authorized view; this is only the focus. */
  snapshot() {
    const s = this.step;
    const rb = s.kind === "confirm" ? this.readBacks.get(s.candidateId) : undefined;
    return {
      revision: this.revision, kind: s.kind, key: "field" in s ? s.field.key : null, listId: "group" in s ? s.group.groupId : null, prompt: s.kind === "answer" && s.part ? s.part.ask : "field" in s ? s.field.question : "prompt" in s ? s.prompt : null,
      personId: "field" in s ? (this.ix.personOf(s.field)?.recordId ?? null) : null,
      readBack: s.kind === "confirm" ? (rb && rb.revision === this.revision && rb.deliveredAtTurn !== null ? ("delivered" as const) : ("needed" as const)) : null,
      /** Candidates that could not be confirmed by voice: the page offers a button for each. */
      confirmOnScreen: [...this.onScreen].filter((k) => this.ix.fields.get(k)?.pending),
      /** Answers read back together. */
      group: s.kind === "confirm" && s.items ? s.items.map((i) => i.field.key) : [],
      /** "failed": the question could not be said, also not on the automatic second try. */
      delivery: this.undelivered ? ("failed" as const) : ("ok" as const),
      saving: this.uncertain === null ? ("ok" as const) : ("unclear" as const), started: this.opened,
      /** Voice could not understand the answer to this question: the page points to its box. Null once the question changed. */
      typeOnScreen: this.typeHere !== null && "field" in s && s.field.key === this.typeHere ? this.typeHere : null,
    };
  }
}

/** Which question, for diagnostics. */
const whereIs = (f: FieldView) => ({ fieldId: f.address.fieldId, ...(f.address.recordId ? { recordId: f.address.recordId } : {}) });
const names = (key: "accepted" | "corrected" | "unclear", parts: readonly string[]) => (parts.length ? { [key]: parts.join(" ") } : {});

/** The speaker says it about themselves. "I think", "I don't know" and "my mother" are not that. */
const ownAnswer = (said: string): boolean =>
  /\b(?:i['’]?m\b(?! (?:not sure|sure|sorry|afraid|helping|calling|here))|i am\b(?! (?:not sure|sure|sorry|afraid|helping|calling|here))|i was|i work|i make|i earn|i get|i live|i do\b(?! not (?:know|think|remember|believe))|i don['’]?t(?! (?:know|think|remember|believe|want to|have (?:it|that|her|his)))|i receive|my (?:own|birthday|date of birth|address|phone|number|cell|email|pay|income|job|employer|last name|social))\b/i.test(said);

/** More answers than this are not read out; the user is asked to say it in other words. */
const MOST_OPTIONS = 4;
const ORDER = ["first", "second", "third", "fourth"];
const DIGITS: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9" };
const NUMBERED = /\bnumber (?:\d+|one|two|three|four|five|six|seven|eight|nine)\b/i;
/** "The second one." -> 1. Only with "one" or "option": "first" alone may be the first name. -1: none. */
function position(said: string, of: number): number {
  const m = /^(?:(?:um|uh|okay|yes|its|it is|i mean|the) )*(first|second|third|fourth|last) (?:one|option)(?: please)?$/.exec(normalizeWords(said).join(" "));
  const n = m ? (m[1] === "last" ? of - 1 : ORDER.indexOf(m[1]!)) : -1;
  return n < of ? n : -1;
}

const UNCLEAR_LEAD = "Sorry, I didn't catch that clearly.";
/** Why a reply did not count as a yes. Said before the value is read back again. */
const NOT_A_YES: Record<string, string> = {
  question: "I wasn't sure if that was a yes.", extra_content: "I heard more than a yes or no.", too_long: "I heard more than a yes or no.", no_clear_yes: "I didn't hear a clear yes or no.", hedge: "I need a clear yes or no.", transcript_uncertain: UNCLEAR_LEAD,
};
/** The user wants something else than to answer: the model has to react to it. */
const isRequest = (said: string): boolean => /\b(?:what|why|how|who|when|where|mean|means|explain|help|change|fix|update|add|remove|delete|skip|later|wait|stop|hold on|repeat|start over)\b/i.test(said.replace(/\bevery other\b/gi, ""));
const sameWords = (a: string, b: string) => normalizeAddressWords(a) === normalizeAddressWords(b);
const OFFER = " You can also type it on screen, or skip it for now.";
/** Said before the question when an answer could not be used. Other reasons ask for one missing part instead. */
const LEADS: Record<string, string> = {
  TRANSCRIPT_UNCERTAIN: UNCLEAR_LEAD, NOT_WHAT_WAS_SAID: "Sorry, I want to be sure I get this right.", WRONG_KIND: "Sorry, I want to be sure I get this right.", ANSWER_YES_OR_NO: "I need a clear yes or no for this one.", NOT_ASKED_YET: "", CHOICE_UNCLEAR: "I'm not sure which one you mean.", SEVERAL_READINGS: "I heard more than one answer, and I need just one.",
};

/** What to ask when the form engine refuses a grounded value. */
const REFUSED: Record<string, string> = {
  DATE_IN_FUTURE: "That date is in the future. Say so and ask for the date again.", INVALID_DATE: "That is not a valid date. Ask for the month, day and year again.", AMBIGUOUS_DATE: "Ask for the full date with a four-digit year.",
  INVALID_FORMAT: "Say that this can't be used as it is and ask for it again.", OUT_OF_RANGE: "That number can't be right for this question. Ask again.", TOO_LONG: "That is too long. Ask for a shorter answer.", EXCLUSIVE_OPTION: "\"None\" can't be combined with other choices. Ask which it is.",
  REFERENCE_OUT_OF_SCOPE: "This question is only about people who want health coverage. Say so and ask again.", UNKNOWN_RECORD: "That person is no longer listed. Ask again.", FIELD_NOT_APPLICABLE: "That question no longer applies. Go on with the context.",
};
