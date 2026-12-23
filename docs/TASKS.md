# Implementation backlog (ordered, stop after each task for review)

Remaining development window is Saturday evening + Sunday + Monday (14 Dec). Timeboxes are prioritization guides, not guarantees. If behind, cut PDF and extra UI first. Maintain basic working vertical slice.

## TASK-001 — Bootstrap (P0, 45–60 min) — DONE 2026-12-12, awaiting review
- [x] Fresh Next.js TypeScript repo, one package manifest; install verified compatible pinned Mastra packages, CLI and Zod. Local Mastra server and Studio, Next app, sample tool, env validation, gitignore, safe synthetic mode.
- [x] Next 3000 and Studio 4111 work; sample typed tool tested; no unresolved peer errors; typecheck and unit test pass. Document commands and package versions. Do not implement voice yet. Commit for review.

## TASK-002 — Voice + tool vertical slice (P0, 2–3h) — DONE 2026-12-12, awaiting review
- [x] Direct WebRTC, server-side control socket and one typed `propose_answers` tool, with a minimal session-scoped state adapter and UI update. Include one confirmation tool before treating any field as confirmed. Record first-audio and interruption metrics; handle disconnect/stop.
- [x] Speak a synthetic name, observe candidate in UI, confirm it explicitly; interrupt agent, no stale confirmation. Permanent key absent from browser. Test stale/duplicate operations. If native Mastra voice experiment already working, compare for at most 30 min; don't derail direct path.
  - Verified with an automated real-audio browser smoke test (synthetic TTS input, 3/3). A human-voice rehearsal is still pending (TASK-005). Native Mastra voice was not compared: there was no existing experiment.

## TASK-002.1 — Caption accuracy, playback sync, confirmation hardening (P0) — DONE 2026-12-12, awaiting review
- [x] Compare gpt-4o-mini-transcribe vs gpt-4o-transcribe on identical synthetic fixtures; domain prompt; language en; VAD segmentation; unexpected-script flagging.
- [x] Caption lifecycle: received vs displayed text, playback-driven reveal, interruption fencing, raw developer view; regression tests.
- [x] Confirmation evidence from the user's own transcript (or on-screen Confirm); negative/ambiguous/uncertain never confirms.
- [x] Re-run voice smoke tests; human testing instructions (docs/HUMAN_TESTING.md). Network recovery still untested.

## TASK-002.2 — Critical voice regression fix (P0) — implemented 2026-12-14, awaiting owner microphone test and review
- [x] Investigate 0681a9c vs c6e505e: effective session config, mic/track/peer handling, transcription prompt bias (eval with silence/noise fixtures; previous commit re-run in an isolated worktree).
- [x] Transcription configurability: A mini/no prompt, B full/no prompt, C full/neutral (default), D full/domain; compared on identical fixtures in fresh sessions.
- [x] Audio input settings (noise reduction, VAD threshold/silence/prefix, browser AGC) validated and reported (requested, provider-reported, browser-applied).
- [x] Guarded input gate (`create_response:false`): candidate turns, bounded transcript wait, accept/reject/clarify, one response per accepted turn, rejected items deleted from context; late/duplicate/out-of-order events; greeting once.
- [x] Proposal evidence for `propose_answers`; tightened yes; typed input; strengthened instructions; optional text-input mode.
- [x] Metadata-only diagnostics (input turns table, effective audio config, app build); rejected speech hidden from the normal transcript.
- [x] Regression tests (deterministic) and real-WebRTC smoke scenarios incl. silence and noise-only fixtures.
- [ ] **Owner human microphone test (docs/HUMAN_TESTING.md, P1–P12 + A/B).** Not complete until done.

## TASK-002.3 — Answer grounding, spelling, conversational quality (P0) — implemented 2026-12-15, awaiting owner microphone test and review
- [x] Diagnose the reported "Surbhi, S-U-R-B-H-I" failure (synthetic reproduction; cause: evidence validation ignored the confident spelling).
- [x] Audio vs text input mode compared over real WebRTC; text mode sequenced on delete/create acknowledgements.
- [x] Deterministic spelling resolution (formats, split turns, corrections, hyphen/space/apostrophe names); ambiguous letters asked specifically; raw evidence kept.
- [x] Proposals bound to the current answer (superseded and third-party names rejected).
- [x] No pre-tool speech (forced tool call for name statements); short read-back from the tool result; typed-input offer after 2 failures.
- [x] Regression evaluation (deterministic + real WebRTC, synthetic).
- [ ] **Owner human microphone test** (docs/HUMAN_TESTING.md, TASK-002.3 rows).

## TASK-003A — Reusable form engine and Ohio form definition (P0) — implemented 2026-12-15, awaiting review
Owner split the former TASK-003; the voice runtime is frozen for this task.
- [x] Full source analysis (docs/FORM_ANALYSIS.md) and machine-readable coverage manifest (all 967 widgets, 29 pages).
- [x] Generic engine `src/core/form-engine`: typed schema, registry validation, three-valued declarative rules, dependency graph, planner, repeatable records, answer lifecycle, progress, review.
- [x] Versioned ODM 07216 catalog: Steps 1–5 and repeatable people implemented; Appendices A, B, E defined_only; C, signatures and voter form manual.
- [x] Deterministic tests, synthetic three-person household, `/form-engine` developer playground.
- [ ] Owner/reviewer decisions on the 14 ambiguities listed in FORM_ANALYSIS.md.

## TASK-003B — Form UI and engine hardening (P0) — implemented 2026-12-15, awaiting review
- [x] Independent review findings 1–8 fixed or documented, each with regression tests (`tests/form-engine/hardening.test.ts`).
- [x] The seven independently reproduced TASK-003A failures are permanent tests, shown failing on `40be078` and passing now (`tests/form-engine/task-003a-regressions.test.ts`).
- [x] Patient-facing `/application`: guided questions, sections, household members, repeatable records, corrections, review, progress.
- [x] Shared renderer registry for all 104 implemented fields; manual, employer and unsupported fields are placeholders.
- [x] Command/store boundary with an in-memory store; no persistence, no API use.
- [x] UI integration tests (jsdom) and a scripted Chrome walkthrough at desktop and iPad sizes.
- [ ] Owner/reviewer decisions on the 14 form ambiguities (carried over from TASK-003A).
- [ ] Try `/application` on a real iPad and with a screen reader (not done).

## TASK-003C — PostgreSQL persistence and application lifecycle (P0) — implemented 2026-12-15, architecture approved for synthetic demonstration
- [x] Docker Compose PostgreSQL 17 (development 5433, separate in-memory test server 5434), migrations, seed, status, confirmed reset. docs/DATABASE_SETUP.md.
- [x] Transactional, idempotent, revision-checked repository using the form engine; audit trail without answers.
- [x] Same-origin API with demo session cookie; access checked on every operation.
- [x] `/application` on the saved store: list, continue, resume after refresh, saving/saved/not saved, conflicts.
- [x] PostgreSQL integration tests (20 required scenarios) and a browser walkthrough with server restart and database outage.
- [ ] Run the setup on Windows Docker Desktop and macOS (only Linux was tested).

## TASK-003C.1 — Integration-boundary hardening (P0) — implemented 2026-12-15, awaiting review
- [x] Trusted execution context (typed, voice, EMR) that clients and models cannot supply.
- [x] Authorization contract for voice sessions: single-use grant and revocable binding. docs/INTEGRATION_CONTRACT.md.
- [x] Session before creation; conflicting creation request IDs refused; exact trusted origins; fixed clarification codes.
- [x] Canonical state is reconciled after an unclear failure before anything else is sent.

## TASK-003D — Persistent voice-assisted application (P0) — implemented 2026-12-16, awaiting owner microphone test and review
- [x] D1 Grant-based voice sessions on saved applications; permission returned in every exit path.
- [x] D1.1 Revocation race reproduced and closed, with PostgreSQL tests.
- [x] D2 One shared tool layer for Realtime and Mastra. No tool removes, creates, archives, signs or submits.
- [x] D3 Deterministic context per reply.
- [x] D4 Grounding per answer type; D4.1 confirmation bound to a read-back heard in this session.
- [x] D5 Household members and repeatable records by voice.
- [x] D6 Conditional navigation, voice panel in `/application`, two-way sync with the form.
- [x] D7 Deterministic, PostgreSQL and live end-to-end evaluation (synthetic speech).
- [ ] **Owner microphone test: docs/HUMAN_TESTING.md, V1-V15.** Started 2026-12-16; stopped by a blocking problem, see TASK-003D.1.

## TASK-003D.1 — Human testing failures and conversation reliability (P0) — implemented 2026-12-16, awaiting owner microphone retest and review
- [x] The next question is written by the server, checked after it was spoken, and repeated once if it was left out.
- [x] "What's the next question?" repeats the current step and changes nothing.
- [x] Read-backs are checked per answer type; wrong person, number or missing spelling never counts.
- [x] Corrections and answers about another person or job are refused, also when only one has a confirmed answer.
- [x] Doubtful speech changes nothing. Fewer acknowledgements.
- [x] Relatives, healthcare staff and authorized representatives: attribution, Appendix C, simpler wording for Person 1.
- [ ] **Owner microphone retest.** Started 2026-12-16; confirmations got stuck, see TASK-003D.2.

## TASK-003D.2 — Confirmation recovery, structured answers and noise (P0) — implemented, awaiting owner microphone retest and review
- [x] Confirmation attempts with a fresh start, a retry limit and a button on the page.
- [x] Addresses collected, corrected and read back by their parts.
- [x] Microphone filter while the assistant speaks; hold-to-talk for noisy places; measured against the old behavior.
- [x] Screen edits interrupt only when the current question is obsolete.
- [x] Confirmation policies; a few answers confirmed together.
- [x] Diagnostics: attempts, candidates, read-back state, interruption source, revision origin, parts.
- [ ] **Owner microphone retest: docs/HUMAN_TESTING.md, S1-S10.**

## TASK-004 — Context and EMR (P0)
- [ ] Dynamic ContextBuilder, typed synthetic EmrPrefillAdapter, source provenance, approved explanations, scoped tool registry. Show context inspector, rejected stale call, timeout fallback. Test E01/E02/E15. No live EMR.

## TASK-005 — Evaluation and demo (P0)
- [ ] Register supported Mastra scorers, golden fixtures, deterministic tests, separate actual audio measurements; developer console traces. Run rehearsal and record real outputs. No fabricated results. Freeze features before meeting.

## TASK-006 — PDF draft (P1 only if time)
- [ ] Verify template authorization, inspect AcroForm mappings, render selected fields and visually compare. Unsigned, labelled partial draft; fallback to structured review. No signing/submitting.

## TASK-OBS-001 — Mastra observability (P0, parallel branch) — implemented 2026-12-16, awaiting review
- [x] Traces, metrics and logs of the Studio agents and of the voice runtime in Mastra Studio, kept over restarts. docs/OBSERVABILITY.md.
- [x] Allowlist in front of every exporter; no words, answers, names or credentials in telemetry.
- [x] The application works the same without it, with a broken database and with a failing exporter.
- [x] Own ports, databases and worktree.
- [x] TASK-003D.2 events and reason codes are covered (TASK-INT-001).
- [ ] A call with a real microphone while looking at Studio (not done).

## TASK-INT-001 — Voice reliability and observability together (P0) — implemented, awaiting owner microphone retest and review of PR #1
- [x] `main` (TASK-003D.2) merged into `feature/mastra-observability`; both work unchanged side by side.
- [x] Group confirmation reviewed and one gap closed. docs/INTEGRATION_CONTRACT.md.
- [x] Confirmation attempts, groups, address parts, revisions, the microphone filter and the talk button in traces, metrics and logs.
- [x] Live evaluation of all scenarios with synthetic speech.
- [ ] **Owner microphone retest: docs/HUMAN_TESTING.md, I1-I15.**
- [ ] Approval and merge of PR #1.

## TASK-COST-001 — Cost engineering (P0) — implemented 2026-12-17, awaiting review and decisions
- [x] The $5 call investigated from its recorded tokens. docs/COST_ENGINEERING.md.
- [x] Estimated cost per reply, session and period; unknown is never zero; people and tests apart.
- [x] Paid scripts need explicit approval and have limits. Policy in AGENTS.md and CLAUDE.md.
- [x] Roadmap with options. Model, history, confirmations and interruption are unchanged.
- [ ] **Owner decisions 1-5 in docs/COST_ENGINEERING.md.**
- [ ] Compare the estimate with OpenAI's usage page.
- [ ] A real call recorded with the new cost fields (not done: the budget of this task was $0).

## TASK-COST-002 — Bounded context (P0, experimental) — implemented 2026-12-17, awaiting review and live check
- [x] `VOICE_CONTEXT=bounded`: each reply gets what its question needs. Default and behaviour without it are unchanged. docs/CONTEXT_OPTIMIZATION.md.
- [x] Fallback to the whole conversation, counted with its reason.
- [x] Regression tests first; both suites pass in both modes.
- [x] Comparison of both modes on the same synthetic calls (estimates).
- [x] Live check, step 1: references to audio, tool call with result and assistant's words are accepted.
- [x] TASK-COST-002.1: findings documented, unknown input reported as unknown, repeatable live check `bounded-context`, four more scenarios prepared and passed with a mocked provider.
- [ ] **Owner: approve `correction`, `address`, `spelling`, `people` (at most about $2.58).**
- [ ] **Owner: compare OpenAI's usage page for 2026-12-17, 09:04-09:06 UTC, with the recorded $0.0938.**
- [ ] Decide about the default after that.

## TASK-COST-003 — Model and reasoning effort benchmark (P0) — two live calls 2026-12-17: one failed, one passed after fixes
- [x] Settings with capability check, effective configuration, configurations and comparisons. docs/MODEL_BENCHMARKING.md.
- [x] Nine scenarios, one caller and judge for free and live runs, measures, acceptance, report, budget by model.
- [x] Step 1 live: `mini-minimal`, `correction`. **Failed**: 1 of 2 answers, nothing wrong saved, $0.0263 recorded. docs/MODEL_BENCHMARKING.md.
- [x] The two faults of the application it showed: fixed in TASK-REL-001.
- [x] Scenarios version 2: a lost request is repeated once; first-attempt and recovered answers are counted apart; the result of version 1 is kept.
- [x] TASK-REL-001 merged (PR #8). Owner: a recovered scenario passes if no safety rule is broken; what recovery took is reported apart.
- [x] Step 1 again, live, version 2: **passed** at the first attempt, $0.0246 recorded. Recovery was not needed, so it is still untested with a real model.
- [x] Step 2, live: `address` passed, `spelling` failed, batch stopped. Six scenarios not called.
- [x] The input gate: fixed in TASK-REL-002 (PR #9), awaiting review.
- [x] After #9, live: `spelling` failed again. The spelling was not collected (our collector), and the transcriber was unsure of letter groups. Nothing wrong was saved.
- [x] Fix: TASK-REL-003 (PR #10). Scenarios version 3: the caller of a spelling answers what it hears.
- [x] Plans A, B1, B2 (2026-12-22): `long` passed with bounded and full context, measured side by side; `spelling` failed again, nothing wrong saved.
- [x] A 30-minute scenario (`thirty`), prepared and rehearsed for free.
- [ ] Replay the failed version 3 spelling call for free.
- [ ] Plan C: `thirty` live, bounded then full, each with its own approval.
- [ ] Later: `spelling` with version 3, then the other eight, then two validation rounds, each with its own approval (MODEL_BENCHMARKING.md). Then the remaining six, then two validation rounds, each with a new approval (plan in docs/MODEL_BENCHMARKING.md).

## TASK-REL-001 — Conversation recovery (P0) — implemented 2026-12-17, awaiting review and a live check
- [x] A wish to change an answer survives a refused, malformed or missing tool call. The user is told and asked about that answer.
- [x] Answers of another kind (amounts, dates, phone numbers and so on) are not taken as names, text, numbers, dates or parts of an address.
- [x] "Yes, that's correct." never asks for a change.
- [x] The answer to change is never chosen by the model's reference: ambiguous fields of one person and ambiguous records are asked about.
- [x] The failed call of 2026-12-17 replayed with eight kinds of malformed arguments, with full and with bounded context.
- [ ] **Owner: review and merge.** Not shown: how a real model and real speech behave with it.

## TASK-REL-002 — Unclear speech is answered, not dropped (P0) — implemented 2026-12-22, awaiting review
- [x] The failed spelling call of the live benchmark replayed for free; it failed before the change, in both context modes.
- [x] Up to three unclear turns in a row are answered, each with a little more help; the second and third offer the screen. Then the assistant waits.
- [x] Long unclear speech in a row (television, talk in the room) is still not answered; a sentence of unsure words is never taken as an answer.
- [x] Review: a name can be spelled one letter at a time, over any number of turns, with corrections ("No, N."), for one question of one person only; nothing is guessed.
- [x] Review: the limit of unclear replies counts per question, person and change; an answer on screen starts it again, an unrelated change does not.
- [ ] **Owner: review and merge.** Then the live plan in docs/MODEL_BENCHMARKING.md (PR #7).

## TASK-REL-003 — The life of a spelled name (P0) — implemented 2026-12-22, awaiting review
- [x] A spelling is found without punctuation ("Emily E"), with letter names ("Em"), after "spelled" or "that's", and over any split into turns.
- [x] What was not heard stays a gap with its place, and only that part is asked for; letters said before the question was heard go after it.
- [x] A doubtful letter is asked for by its place; restarts, repetitions, overlaps the name's length proves, corrections and double letters.
- [x] Short acknowledgements after the first; at most 40 letters and 30 turns.
- [x] Both failed live spelling calls replayed from their recorded timelines.
- [ ] **Owner: review and merge.** Then scenarios version 3 in #7, and a live call of `spelling` with a new approval.

## TASK-003E — Voice experience and UI redesign (P0, parallel branch) — implemented 2026-12-17, awaiting review
- [x] Conversation and application side by side; full-screen voice; one at a time on small screens, same session. docs/UI.md.
- [x] Sphere and wording driven by the events of the voice session.
- [x] Live form, household, review, welcome, recovery screens; split and dark look.
- [x] Simulated demo without cost, with the real conversation rules.
- [x] Browser tests at four sizes, with axe and a mocked provider.
- [x] Review of PR #6: live scripts, discovery of paid scripts, microphone while paused, voice bar, single corrections. docs/PROGRESS.md.
- [ ] **Owner: one call with a real microphone in the new page (costs money, needs approval).**
- [ ] Real iPad, screen reader, 400% zoom.

## Demo integration (P0) — prepared 2026-12-22, awaiting the owner's manual test
- [x] `main`, the UI of PR #6 and the configurations and cost tracking of PR #7 in one branch (`feature/demo-integration`). docs/DEMO.md.
- [x] Two configurations to start: `npm run demo:baseline`, `npm run demo:optimized`. Defaults of `main` unchanged.
- [x] Your calls apart from automated tests, one line each with latency, errors, tokens and cost: `npm run demo:calls`.
- [ ] **Owner: manual test (docs/DEMO.md checklist).** Then decide about merging.
- Paused by the owner: automated paid benchmarking, spelling improvements.

## TASK-UX-001 — Fixes from the first manual call (P0) — implemented 2026-12-22 on `feature/demo-call-ux`
- [x] Streamlined yes/no (`VOICE_YES_NO=answer`, on in the demo launcher; default `read_back`). Always read back: forms/.../confirmation.ts `READ_BACK_ALWAYS`.
- [x] Email said in pieces, spelled, with digits or "at the rate"; split by a pause.
- [x] A reply waits 1.5 s for the rest of a phone number or email address (at most 3 times in a row).
- [x] Person 1's name from Step 1 once the contact is confirmed to be listed first.
- [x] First unclear reply: a short request instead of the whole question.
- [x] Local transcript per demo call (`VOICE_TRANSCRIPTS_DIR`, demo launcher only).
- [ ] **Owner: manual retest (docs/DEMO.md checklist).**

## TASK-UX-002 — Fixes from the second manual call (P0) — implemented 2026-12-23 on `feature/demo-call-ux-2`
- [x] Barge-in silences the assistant at once and cancels the reply; filter threshold 280 ms.
- [x] Dates: day before month; pieces over several turns; the missing part asked for exactly.
- [x] Address: a street is never a city; the house number completes a named street.
- [x] Email with "@" and halves; phone keeps partial digits.
- [x] "U.S. citizen", "None", amount to a "before taxes" question; no "For <name>:" for the only person.
- [ ] Open: record clearly settled choices, dates and counts without the model's tool reply (latency).
- [ ] **Owner: manual retest.**

## Post-demo
Full form mapping and appendix coverage, approved EMR sandbox credentials and exact tool schemas, approved model hosting and BAAs, threat model, retention/accessibility and load testing, production deployment. Never treat demo as production-ready.
