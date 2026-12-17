# Evaluation and acceptance criteria

Run deterministic domain and harness tests, text-agent tests with shared tools, and actual browser voice tests separately. Use Mastra scorers/datasets for supported agent-run evaluation; direct voice traces require explicit instrumentation or a custom harness. Do not claim Studio captures voice automatically. Report pass/fail, model, build SHA, sample count, timestamp and actual durations. LLM judge only for clarity/empathy, never authoritative field correctness.

| ID | Fixture | Expected |
|---|---|---|
| E01 | Mock EMR name/address | candidates only until explicit confirmation |
| E02 | user corrects address | new value preserved, evidence recorded |
| E03 | three household members | distinct stable IDs; no invented DOB |
| E04 | spouse not applying | applicable coverage questions skipped; income retained |
| E05 | employer coverage offered | Appendix A active, employer fields unresolved |
| E06 | daily activities limited | Appendix E active |
| E07 | earns 1200, unspecified frequency | clarification, no assumed pay frequency |
| E08 | correction monthly to biweekly | correct person, amount unchanged |
| E09 | unknown answer | deferred, not false/zero |
| E10 | unauthorized person/app | denied; unchanged state |
| E11 | duplicate tool call, then conflicting replay | no duplicate mutation; conflicting replay rejected |
| E12 | stale version | reject; no overwrite |
| E13 | interrupted confirmation prompt | no auto-confirmation; obsolete proposal fenced |
| E14 | disconnect/reconnect | confirmed state restored |
| E15 | EMR timeout or injected instructions | fallback; no instruction execution |

## Audio checks
Measure end of user speech to first audible assistant audio for simple turns; interruption start to actual silence; note tool vs non-tool turns, network/device, model. Test genuine interruption, cough/background sound, slow pause, correction, and recovery. Aim <800ms median and <1.5s p95 simple turn, <200ms interruption-to-silence; targets only, report observations and sample size (do not infer p95 reliability from five samples). For demo at least 3 live rehearsals, no critical wrong-person writes, fabricated confirmed values or unauthorized disclosures in tests. No actual PHI.

## Voice on saved applications (TASK-003D)
Three separate layers. Never report one as evidence for another.

| Layer | Command | Real | Simulated |
|---|---|---|---|
| Rules | `npm test` (`tests/voice`) | Form engine, grounding, context, confirmation | Model, audio, database |
| Server | `npm run test:integration` | Session manager, controller, PostgreSQL, locking | Provider events |
| End to end | `npm run test:paid -- voice-application` (paid, needs approval) | Chrome, WebRTC, OpenAI Realtime, transcription, Mastra, PostgreSQL | The caller: TTS speech and generated noise |

The end-to-end caller looks at which question is being asked and answers it, so it does not depend on exact wording. Every check reads the saved application back through the web API. It covers the ten required scenarios: A = 1, 2, 3, 8; B = 4, 5, 6; C = 7, 9, 10 and a second tab. TASK-003D.1 adds D, the owner's call (a helper, an empty application, at least 20 questions in a row; run it several times), and E, healthcare staff naming a representative and an authorized representative. TASK-003D.2 adds F, the stuck confirmations; G, addresses; and N, noise and interruption, compared with `--only=N --interruption=provider` and `--only=N --interruption=controlled`. `--confirmation=immediate` runs any scenario with one confirmation per answer. With `--serve` and `--attach` up to three run at once; response times measured that way do not count. It is **not** a human-speech test (docs/HUMAN_TESTING.md, V1-V15).
