# Observability (TASK-OBS-001)

Traces, metrics and logs of the Studio text agents and of the voice assistant, in Mastra Studio. Everything stays on this computer. **Synthetic data only.** This is a development tool and not a HIPAA-compliant system.

## Start it

On the usual ports, after this branch is merged. Existing applications stay as they are: there is **no new database migration** and nothing to reset.

```bash
git pull
npm ci                   # three new packages
npm run db:up            # if PostgreSQL is not running
npm run dev:mastra       # terminal 1, Studio: http://localhost:4111
npm run dev:web          # terminal 2: http://localhost:3000/application
npm run obs:report       # the application's own metrics, while Mastra runs
```

No new setting is required in `.env`. Useful ones:

| Setting | Values | Meaning |
|---|---|---|
| `VOICE_INTERRUPTION` | `controlled` (default), `provider` | `controlled`: while the assistant speaks, the page holds sounds back until they are clearly speech. Short noises do not stop it, but a cough or throat clearing with a longer voiced sound still can. "Stop" alone does not. `provider`: any sound stops it |
| `VOICE_CONFIRMATION` | `grouped` (default), `immediate` | Names, and amounts with their frequency, are read back together or one by one |
| `VOICE_CONTEXT` | `full` (default), `bounded` | Experimental: how much of the conversation a reply sees. [CONTEXT_OPTIMIZATION.md](CONTEXT_OPTIMIZATION.md) |
| `VOICE_DIAGNOSTICS_DIR` | absolute path | One file per call with timings and decisions, never words |
| `OBSERVABILITY` | `on` (default), `off` | See Settings |

Hold-to-talk needs no setting: press "Noisy place? Hold a button to talk" on the page. Restart `dev:mastra` after changing `.env`.

### Next to another checkout

A worktree can have its own ports and databases, so that both run at the same time:

| | Worktree | Usual |
|---|---|---|
| Web | http://localhost:3001 | 3000 |
| Mastra and Studio | http://localhost:4112 | 4111 |
| PostgreSQL, development / tests | 5435 / 5436 | 5433 / 5434 |

In the `.env` of that worktree (never committed), besides the values in `.env.example`:

```
COMPOSE_FILE=compose.observability.yaml
MASTRA_BASE_URL=http://localhost:4112
APP_ORIGINS=http://localhost:3001
POSTGRES_DB=navigator_obs
POSTGRES_TEST_DB=navigator_obs_test
DATABASE_URL=postgresql://navigator:<password>@localhost:5435/navigator_obs
TEST_DATABASE_URL=postgresql://navigator:<password>@localhost:5436/navigator_obs_test
```

`COMPOSE_FILE` matters: without it the `db:` commands and `test:walkthrough` use the containers of the usual checkout. Then `npm run obs:db:up`, `npm run db:migrate`, `npm run dev:mastra` and `npm run obs:dev:web`.

| Command | What it does |
|---|---|
| `npm run obs:report` | Prints the application's own metrics, which Studio does not show. `-- --hours=2` for a shorter period |
| `npm run cost:report` | Estimated costs only. See [COST_ENGINEERING.md](COST_ENGINEERING.md) |
| `npm run obs:clear -- --yes` | Deletes all telemetry of this folder. Stop Mastra first |
| `npm run obs:db:down` | Stops a worktree's databases. The development data is kept |

The port of the Mastra server comes from `MASTRA_BASE_URL`, its allowed browser origins from `APP_ORIGINS`. Origin checks are as strict as before.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `OBSERVABILITY` | `on` | `off`: nothing is recorded, and Mastra uses its normal logger |
| `OBSERVABILITY_DB_PATH` | `data/local/observability/telemetry.duckdb` | Absolute path. One server at a time can use a file |
| `OBSERVABILITY_RETENTION_DAYS` | `7` | 1 to 30 |
| `OBSERVABILITY_LOG_LEVEL` | `info` | Lowest level that is stored |

Two settings of Mastra itself: `mastra dev` downloads model prices from models.dev once a day (no application data is sent) and reports usage of its CLI. `MASTRA_AUTO_REFRESH_PRICING=false` and `MASTRA_TELEMETRY_DISABLED=1` turn both off.

## Architecture

```
Realtime events -> VoiceSessionController.record() ----\
planReply, tool calls -> ConversationBackend (wrapped) --> VoiceRecorder \
commands, loads -> ApplicationRepository (wrapped) ------> spans,         > SafeExporter -> MastraStorageExporter -> DuckDB -> Studio
transactions -> diagnostics channel in db/pool.ts -------> metrics, logs /   allowlist       batches, retries
Studio text agents -> Mastra's own tracing -----------------------------/    limits
```

| File in `src/observability` | Purpose |
|---|---|
| `types.ts` | The only part the voice runtime knows. No Mastra types; contains the version that does nothing |
| `voice-instrumentation.ts` | Turns the events of one call into traces |
| `harness-instrumentation.ts` | Grounding, confirmation, context, questions. For voice and text |
| `database-instrumentation.ts`, `studio.ts` | Repository calls and transactions; tool calls of the text agent |
| `sanitization.ts`, `vocabulary.ts` | The privacy gate and every word it lets through |
| `tracing.ts`, `metrics.ts`, `logging.ts` | Spans and scopes; metric catalog; logger and log limit |
| `storage.ts`, `config.ts`, `index.ts` | DuckDB, settings, start |

**Packages** (exact versions, no upgrade of Mastra):

| Package | Version | Requires |
|---|---|---|
| `@mastra/observability` | 1.25.1 | core >=1.16 |
| `@mastra/duckdb` | 1.19.4 | core >=1.80 |
| `@mastra/loggers` | 1.3.12 | core >=1.0. Was already installed through the CLI |

**Why DuckDB:** Studio's Metrics page needs a store that supports metrics. DuckDB does, and it is a file that is clearly separate from the application's PostgreSQL. Only observability data goes there. Everything else Mastra stores stays in memory, as before.

**Trace context:** provider events arrive over a socket, outside of any request, so they are matched by turn and response ID. Work inside the server runs in an explicit scope (`AsyncLocalStorage`) that names its parent span.

**It cannot break the application:**
- Hooks never throw and never wait. Results and errors pass through unchanged.
- If the database cannot be opened, the server starts without observability and says so once.
- At most 10,000 events wait for storage. After that new ones are dropped, and the terminal reports how many.

## Traces

Each user turn is a trace of its own, and the whole call is one more (`voice.session`). They share the session ID and are linked. One trace for a long call would only be readable after it ended.

```
voice.session
voice.turn                         one per user turn, greeting or follow-up
  audio.speech_detection           provider's speech start to speech end
  speech.transcription             end of the turn to its transcript
  harness.input_gate *             accepted, rejected or clarify, with the reason
  harness.plan_reply               everything the server does before it asks for a reply
    harness.confirmation *         was that a yes? Attempt, retries, candidates, user turns
    structured.collect *           parts of an address: asked, accepted, corrected, unclear
    application.command            for plain answers, without a tool call
      postgres.transaction
    application.load               after a change on screen
    context.build
  realtime.response                requested until finished, with model and tokens
  tool.execute
    harness.grounding *
    harness.confirmation *
    structured.collect *
    application.command
      postgres.transaction
  audio.playback
  audio.readback *                 delivered, interrupted or not said
  audio.interruption *             with its cause
  audio.speech_filter *            what the page's microphone filter decided
harness.notice_change              the page saved something: none, quiet or obsolete
harness.event *                    everything else, with its name in `event`
```

`*` A moment without a duration; Studio shows 0 ms. `form.question_planning` from the task is part of `harness.plan_reply`: the question is chosen by a plain function call inside it and is not timed separately. It appears as the event `question.planned`.

- A turn ends at its last event. "superseded" means a newer turn got the reply.
- In Studio a voice turn appears as an agent run called **Realtime voice assistant (custom runtime)**. No Mastra agent runs: this type is what fills Studio's Metrics page.
- To find all turns of a call, filter traces by the metadata `sessionId`.

**Where to look**

| Question | Look for |
|---|---|
| Why did a yes not count? | `harness.confirmation` in that turn: `code`, `reason`, `attempt` (which read-back), `retry` (failed ones before), `userTurns` (what was looked at), `readBackState` |
| Was a group saved completely? | `harness.event` with `event` = `group.confirmed`, `group.partial` or `group.refused`, and `saved` of `count` |
| Why is the address asked again? | `structured.collect`: `asked`, `unclear`, `corrected`, and `parts` such as `line1:ok zip:missing` |
| What stopped the assistant? | `audio.interruption`, `cause`: `speech_detected`, `push_to_talk`, `application_changed` or `repeat_requested` |
| Was a cough held back? | `audio.speech_filter`, `decision`: `possible_speech`, `sound_held`, `sustained_speech` or `closing_words` |
| Who changed the application? | event `revision.changed`, `origin`: `voice`, `screen` or `reconciled` |
| Which modes were on? | `voice.session`: `interruptionMode`, `confirmationMode`; log `speech_filter.state` says whether the browser really ran the filter |

**References for correlation:** `sessionId`, `turnId`, `responseId`, `toolCallId`, `commandId`, `candidateId`, `candidates`, `recordId`, `applicationRevision`. The application ID is left out.

## Metrics

**In Studio** (made by Mastra from the spans): agent, model and tool duration, tokens by kind, and cost where Mastra knows a price.

**Only with `npm run obs:report` or the API.** Mastra 1.89 stores an application's own metrics, but its Studio has no page for them (Mastra's docs: "Custom metrics are available to view in the Mastra platform, not Studio"). The full catalog with descriptions and labels is `src/observability/metrics.ts`.

| Area | Metrics |
|---|---|
| Voice | `voice_first_audible_ms`, `voice_interruption_to_silence_ms` and `voice_speech_to_silence_ms` (measured in the browser), `voice_speech_stop_to_model_audio_ms`, `voice_model_first_audio_ms`, `voice_transcription_ms`, `voice_response_ms`, `voice_session_ms` |
| Input | `voice_input` by decision and reason, `voice_input_ignored`, `voice_interruption` by cause, `voice_suspected_false_interruption`, `voice_sound_filter`, `voice_sound_filter_ms`, `voice_talk_button`, `voice_talk_button_ms` |
| Confirmation | `confirmation` by code, reason, earlier retries and single or group, `confirmation_group`, `readback`, `confirmation_on_screen` |
| Addresses | `structured_answer`, `structured_part`, `structured_retry` |
| Changes the user asked for that no tool call took up | `change_request` |
| Harness | `grounding`, `tool_call`, `tool_ms`, `context_build_ms`, `context_characters`, `context_facts`, `context_tools` |
| Form | `form_question` (planned, asked, asked again, confirmed, deferred, left for or confirmed on the screen, ...), `form_record_added`, `form_branch`, `form_revision`, `form_change_notice`, `form_changed_elsewhere` |
| Database | `app_command` (conflicts are `STALE_REVISION`), `app_operation_ms`, `app_reconciliation`, `db_transaction_ms`, `db_connection_wait_ms` |
| AI usage | Mastra's token metrics, `transcription_tokens` |

How to read them:
- `confirmation` counts decisions. One user turn can cause two: one when it arrives and one if the model then calls the tool.
- **Suspected** false interruption: sound cut the assistant off and the input gate then rejected it. Nobody listened to it. There is no metric for verified ones.
- `voice_interruption_to_silence_ms` starts when the provider **noticed** the speech. `voice_speech_to_silence_ms` starts when the person **began** to speak, so it includes the filter. They are not comparable.
- Labels are fixed words. IDs are only in traces and logs.
- Use the `aggregate` endpoints for numbers. Paging through the plain `/metrics` list skips and repeats rows with the same timestamp (seen: 1,279 distinct of 1,284).

## Logs

```json
{ "level": "warn", "message": "confirmation.rejected", "traceId": "...", "spanId": "...",
  "data": { "event": "confirmation.rejected", "channel": "voice", "code": "UNCERTAIN", "reason": "hedge",
            "attempt": 1, "retry": 0, "candidates": "cand_0007", "grouping": "single", "userTurns": "4-4", "readBackState": "delivered",
            "fieldId": "parties.contact_is_person_1", "sectionId": "setup", "applicationRevision": 3 } }
```

Opening an entry in Studio leads to its trace. Event names are listed in `vocabulary.ts`. After 20 equal entries in a minute the rest is counted and reported once as `telemetry.suppressed`.

Mastra's own messages are free text and can quote tool arguments. Only their level, error ID, error class and status code are kept, as `mastra.framework`; routine ones are dropped. To read the originals while debugging with fictional data, start with `OBSERVABILITY=off`.

## Privacy

Everything is **rebuilt from an allowlist** before it reaches an exporter or the database. Nothing is searched for and blacked out, because health information in free text cannot be recognized reliably.

- Never copied: input and output of any span, request context, instructions, tool arguments and results, error messages and stacks, thread and resource IDs.
- The one place with words: the demo launcher's local transcript files (`VOICE_TRANSCRIPTS_DIR`, docs/DEMO.md). They are not telemetry and are never sent anywhere.
- Codes must be in the vocabulary. Anything else is stored as `unlisted`, so a name in a code field by mistake is not kept.
- Parts of an address are stored as names and states (`zip:missing`), never as values.
- Question, section and list IDs must exist in the form. References must have the format this program gives them.
- Studio's comments and scores would go straight to the database as free text. They are refused, so "Leave feedback" in Studio gives an error.
- One exporter, to the local file. No cloud exporter is configured.
- Mastra listens on localhost only. The file is in a folder only the owner can open, and Git ignores it.
- Data older than 7 days is removed, one minute after the start and then every 6 hours.

**What it still shows:** which questions were asked, whether they were answered, and which sections apply. With real people this could hint at their situation, for example that a disability section became relevant. Real data would need access control, encryption, an agreed retention period and a legal review. None of that exists here.

## Limits

| Not available | Why |
|---|---|
| The application's own metrics in Studio | No page for them in this version. Use `npm run obs:report` |
| Cost of voice calls in Studio's cost column | Mastra's estimate returns nothing for `gpt-realtime-2.1`, so it shows "Not priced". Our own estimate is in the metadata of `realtime.response` and `voice.session`, and in `npm run cost:report` ([COST_ENGINEERING.md](COST_ENGINEERING.md)) |
| Complete input tokens of silent replies | OpenAI often reports 0 or too few input tokens for replies without audio. Marked `inputReported`. [COST_ENGINEERING.md](COST_ENGINEERING.md), "Recorded, estimated, unknown" |
| What the web app does | Next.js is another process, and only one can use the DuckDB file. A change on screen appears in the call as `application.changed`, without its own transaction |
| Who pressed Confirm on the page, and when | Happens in the web app. The call sees it at its next look at the application, as `question.confirmed_on_screen` |
| Text agent: confirmations in groups | The Studio agent confirms one by one; groups are a voice setting |
| Scores of Mastra scorers | Refused like comments. TASK-005 needs a checked way in for the number without its explanation |

## Adding events later

1. A new reason code has to be added to `vocabulary.ts`, otherwise it is stored as `unlisted`. A test reads the sources and fails if one was forgotten.
2. A new event kind in `record()` is ignored in voice traces until it is handled in `harness-instrumentation.ts`, or registered with `registerEvent`.
3. New data needs an entry in `FIELDS` (`sanitization.ts`): a number, a fixed word or a strict ID format. Never free text.
4. A new browser measurement needs an entry in `ClientMetricSchema`, a name in `metrics.ts` and a line in `VoiceRecorder.clientMetric`.

## Problems

| What you see | What to do |
|---|---|
| "Observability is off for this run" | Another server uses the file, or it is damaged. Stop the other one, or `npm run obs:clear -- --yes` |
| "Another development server instance is already running" | The old `mastra dev` is still stopping. Wait a few seconds |
| "N events could not be recorded" | Storage did not keep up or failed. The application is not affected |
| Traces but no metrics | Check the period at the top of the page |
| `unlisted` | A code is missing in `vocabulary.ts` |
| The web app refuses changes with `CROSS_ORIGIN` | `APP_ORIGINS` must be exactly the address in the browser |

## Results of the integration (TASK-INT-001), 2026-12-16

Both branches together: `main` at `fd2b67d` (TASK-003D.2) merged into `feature/mastra-observability` at `594cf32`; common ancestor `b3b28d4`. All callers were **synthetic speech**. **No person has tested this with a microphone.**

| Command | Result |
|---|---|
| `npm test` | 1,089 passed. 1,050 from the two branches, 39 new |
| `npm run test:integration` | 106 passed. 100 from the two branches, 6 new |
| `typecheck`, `lint`, `build:web`, `build:mastra`, `test:walkthrough` | No errors; both walkthroughs passed |

**Live calls** (Chrome, WebRTC, OpenAI Realtime, Mastra, PostgreSQL; `eval:voice-application`). Every check reads the saved application back.

| Scenario | Runs passed |
|---|---|
| A applicant, household, save and resume | 1 of 1 (19 checks) |
| B job and pay together, correction, appendix | 1 of 1 (11) |
| C interruption, manual edit, second tab | 1 of 1 (12) |
| D helper, 24 questions in a row | **3 of 4** (10 or 11) |
| E staff, authorized representative | 1 of 1 (7) |
| F confirmation recovery | 2 of 2 (9) |
| G addresses, ZIP correction | 2 of 2 (8) |
| H hold-to-talk | 1 of 1 (6) |
| N noise, both modes | 2 of 2 (6) |

The failed D run, with observability off, got stuck at a first name. The synthetic caller spells "E, M, I, L, Y" with pauses long enough that the provider ends the turn in the middle, and it repeats the same recording every time. The harness refused the fragments (`SPELLING_UNCERTAIN`) and saved nothing wrong. A person who spells slowly can have the same problem. `VOICE_VAD_SILENCE_MS` is the setting to try; it was not changed.

In no run was a value saved that was wrong, duplicated, out of date or about another person.

**Noise**, one second into a question. How often the assistant was cut off:

| Sound | `controlled` | `provider` |
|---|---|---|
| Keyboard, door, generated cough and throat noise | 0 of 11 | 0 of 12 |
| Nearby conversation, quiet | 0 of 3 | 3 of 3 |
| Voiced cough, three coughs, throat clearing, television | 12 of 12 | 12 of 12 |
| Toddler babble | 2 of 3 | 2 of 3 |
| **Meant to interrupt:** a sentence | 3 of 3 | 3 of 3 |
| **Meant to interrupt:** "Stop." | **0 of 3** | 3 of 3 |
| Short yes or no while it is silent | 12 of 12 heard | 12 of 12 heard |
| Application changed by a sound | never | never |

TASK-003D.2 reported 0 of 2 for coughs with the filter. The filter is the same; the recording is not. Run offline, the cough used there has too little voiced sound to pass, the one used here has enough (380 ms). So **the filter stops some coughs, not all**.

**Speed.** Scenario D, alone on the server, one complete call each. Median / p90 in ms:

| | Observability on | Off |
|---|---|---|
| Transcript accepted to reply requested (our server) | 23 / 30 (n=38) | 19 / 28 (n=38) |
| Tool call | 22 / 44 (n=10) | 23 / 47 (n=10) |
| Database command | 16 / 21 (n=40) | 16 / 21 (n=40) |
| End of the turn to transcript (provider) | 425 / 544 (n=38) | 676 / 1311 (n=39) |
| Speech stopped to first audible reply (browser) | 1341 / 2590 (n=38) | 3214 / 5117 (n=39) |

The "off" call was slower only because the provider was slower at that time. Our own part differs by a few milliseconds. Building the context took 0.6 ms in the median (n=461, all calls).

- Speech to first audible reply: **the target of 800 ms is not met.**
- Interruption to silence, after the provider noticed the speech: median 116 ms (n=15) `controlled`, 102 ms (n=22) `provider`. The target of 200 ms is met.
- From the beginning of speech, with the filter: median 1224 ms (n=8). Not comparable with the line above.

**Telemetry of these calls:** 431 traces, 4,548 spans, 1,208 log entries. No `unlisted` code, no span left open or without its parent. A search for the spoken names, employer, street, ZIP codes, phone number, prompt text, API key and database password found nothing. All of it was still there after a restart.

**In Studio**

| | |
|---|---|
| ![Rejected](images/observability/confirmation-rejected.png) A confirmation is rejected ... | ![Recovered](images/observability/confirmation-recovered.png) ... and the next read-back is confirmed |
| ![Group](images/observability/group-confirmed.png) Two answers confirmed together | ![ZIP](images/observability/zip-corrected.png) A corrected ZIP code, without the digits |
| ![Filter](images/observability/speech-filter.png) The microphone filter let speech through | ![One call](images/observability/one-call.png) All turns of one call |

Metrics and logs: the images in the next section were taken again with the integrated version.

## Results of TASK-OBS-001 alone, 2026-12-16

Before the integration. Kept for comparison.

All callers were **synthetic speech** (TTS) through a fake microphone in Chrome, with the real OpenAI Realtime service, Mastra and PostgreSQL. **No person has tested this with a microphone.**

**Checks**

| Command | Result |
|---|---|
| `npm test` | 940 passed (35 new) |
| `npm run test:integration` | 99 passed (3 new), on this worktree's own database |
| `typecheck`, `lint`, `build:web`, `build:mastra` | No errors. The built Mastra server was started and served stored traces |
| Trial merge with the uncommitted TASK-003D.2 | No conflicts; type check clean; 1,050 tests passed |

Five deliberate changes to the code each made a test fail: wrong turn, wrong end time, input copied, framework text copied, codes not checked.

**Calls**

The script answers, confirms, says "Maybe, I think so", talks over a read-back, plays noise, changes an answer in the form during the call, skips a question, and ends or is replaced by a second tab.

| Seen in Studio | |
|---|---|
| Ambiguous yes | `confirmation.rejected`, `UNCERTAIN`, `hedge`, with the question and turn |
| Interrupted read-back | `audio.interruption` and `audio.readback: interrupted` in the turn that was cut off; what the user says next is refused as a confirmation with `NOT_READ_BACK` |
| Noise | `input.rejected` or `input.clarification` with low confidence |
| Change on screen | `application.changed`, then `application.load` in the next turn |
| Second tab | First session ends with `replaced` |
| Restart of Mastra | All traces still there |

After all calls, the stored spans, logs and metrics were searched for the spoken names and words, the prompt text, the API key and the database password: none found. No span was left open, and no code was `unlisted`.

**Speed, observability on and off.** Six calls in the order on, off, off, on, on, off. Medians in ms:

| | On | Off |
|---|---|---|
| Our server: transcript to reply requested | 14 (n=42) | 13 (n=41) |
| Provider: reply requested to first audio | 781 (n=45) | 768 (n=45) |
| Speech stopped to accepted transcript | 516 (n=40) | 498 (n=39) |
| Speech stopped to first audible sound, browser | 1572 (n=42) | 1828 (n=42) |
| Interruption to silence, browser | 114 (n=5) | 105 (n=4) |

Single calls ranged from 1406 to 2034 ms (on) and 1445 to 1988 ms (off) to the first audible sound. That is the provider and the network, not observability. In a test without a network, one turn took about 1 ms longer and used about 3 ms more processor time.

**Failures tried:** switched off; damaged database file with a running server (one message, the agent still answered); exporter that always fails; storage that never answers; invalid metadata; errors inside the instrumentation; cancelled and interrupted replies; ended, replaced and refused sessions. In the tests, what is sent to the provider and saved is identical with observability on, off and failing.

**Studio** (synthetic data):

| | |
|---|---|
| ![Traces](images/observability/traces.png) | ![One voice turn](images/observability/trace-voice-turn.png) |
| ![Text agent](images/observability/trace-text-agent.png) | ![Metrics](images/observability/metrics.png) |
| ![Logs](images/observability/logs.png) | |
