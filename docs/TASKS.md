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

## TASK-002.2 — Controlled voice input and background speech (P0) — DONE 2026-12-14, awaiting review
- [x] Controlled baseline: TASK-002 vs TASK-002.1 vs new settings on identical synthetic fixtures (silence, noise, babble, background speech, hesitation, intentional answers). Main Realtime model unchanged.
- [x] Preprocessing: configurable OpenAI noise reduction (near/far/off), VAD threshold/silence/prefix (0.75/700/300), browser AGC toggle, actual mic settings shown.
- [x] Input acceptance gate: server-controlled responses (`create_response:false`, `interrupt_response:false`), item-ID correlation, rejected items deleted from context, no duplicate responses, delayed transcripts cannot accept obsolete turns, controlled barge-in, distance heuristic. No extra LLM call.
- [x] Grounded `propose_answers` (value must be in the user's own words); rejected input never mutates state.
- [x] Push-to-talk mode (press clears + barge-in, release commits; taps discarded).
- [x] Tests and live evaluation; limitations of background-speaker isolation documented (PROGRESS, HUMAN_TESTING H15–H20).

## TASK-003 — Domain + persistence (P0)
- [ ] PostgreSQL state, schema and transactional executor; members and 25–35 selected logical fields; confirmation, correction, deferred answers, branching for non-applicant, A/E; scoped live UI. Tests E03–E12. Resume from canonical DB after reconnect.

## TASK-004 — Context and EMR (P0)
- [ ] Dynamic ContextBuilder, typed synthetic EmrPrefillAdapter, source provenance, approved explanations, scoped tool registry. Show context inspector, rejected stale call, timeout fallback. Test E01/E02/E15. No live EMR.

## TASK-005 — Evaluation and demo (P0)
- [ ] Register supported Mastra scorers, golden fixtures, deterministic tests, separate actual audio measurements; developer console traces. Run rehearsal and record real outputs. No fabricated results. Freeze features before meeting.

## TASK-006 — PDF draft (P1 only if time)
- [ ] Verify template authorization, inspect AcroForm mappings, render selected fields and visually compare. Unsigned, labelled partial draft; fallback to structured review. No signing/submitting.

## Post-demo
Full form mapping and appendix coverage, approved EMR sandbox credentials and exact tool schemas, approved model hosting and BAAs, threat model, retention/accessibility and load testing, production deployment. Never treat demo as production-ready.
