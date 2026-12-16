# Observability (TASK-OBS-001)

Traces, metrics and logs of the Studio text agents and of the voice assistant, in Mastra Studio. Everything stays on this computer. **Synthetic data only.** This is a development tool and not a HIPAA-compliant system.

## Start it

This work has its own checkout, ports and databases, so it runs next to another one.

| | This worktree | Usual |
|---|---|---|
| Web | http://localhost:3001 | 3000 |
| Mastra and Studio | http://localhost:4112 | 4111 |
| PostgreSQL, development / tests | 5435 / 5436 | 5433 / 5434 |

`.env` (never committed) needs these values besides the ones in `.env.example`:

```
MASTRA_BASE_URL=http://localhost:4112
APP_ORIGINS=http://localhost:3001
POSTGRES_DB=navigator_obs
POSTGRES_TEST_DB=navigator_obs_test
DATABASE_URL=postgresql://navigator:<password>@localhost:5435/navigator_obs
TEST_DATABASE_URL=postgresql://navigator:<password>@localhost:5436/navigator_obs_test
MASTRA_AUTO_REFRESH_PRICING=false
MASTRA_TELEMETRY_DISABLED=1
```

```bash
npm ci
npm run obs:db:up        # databases of this worktree (compose.observability.yaml)
npm run db:migrate
npm run dev:mastra       # terminal 1: http://localhost:4112
npm run obs:dev:web      # terminal 2: http://localhost:3001/application
```

In Studio, open **Traces**, **Metrics** and **Logs** on the left. With Mastra and the web app running, `node --env-file=.env scripts/observability/voice-eval.mjs` makes a call with synthetic speech (uses OpenAI and Chrome).

| Command | What it does |
|---|---|
| `npm run obs:report` | Prints the application's own metrics, which Studio does not show. `-- --hours=2` for a shorter period |
| `npm run obs:clear -- --yes` | Deletes all telemetry of this folder. Stop Mastra first |
| `npm run obs:db:down` | Stops this worktree's databases. The development data is kept |

The port of the Mastra server comes from `MASTRA_BASE_URL`, its allowed browser origins from `APP_ORIGINS`. Without these variables both are what they were before. Origin checks are as strict as before.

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
    harness.confirmation *         was that a yes?
    application.command            for plain answers, without a tool call
      postgres.transaction
    application.load               after a change on screen
    context.build
  realtime.response                requested until finished, with model and tokens
  tool.execute
    harness.grounding *
    harness.confirmation *
    application.command
      postgres.transaction
  audio.playback
  audio.readback *                 delivered, interrupted or not said
  audio.interruption *
```

`*` A moment without a duration; Studio shows 0 ms. `form.question_planning` from the task is part of `harness.plan_reply`: the question is chosen by a plain function call inside it and is not timed separately.

- A turn ends at its last event. "superseded" means a newer turn got the reply.
- In Studio a voice turn appears as an agent run called **Realtime voice assistant (custom runtime)**. No Mastra agent runs: this type is what fills Studio's Metrics page.
- To find all turns of a call, filter traces by the metadata `sessionId`.

**References for correlation:** `sessionId`, `turnId`, `responseId`, `toolCallId`, `commandId`, `candidateId`, `recordId`, `applicationRevision`. The application ID is left out.

## Metrics

**In Studio** (made by Mastra from the spans): agent, model and tool duration, tokens by kind, and cost where Mastra knows a price.

**Only with `npm run obs:report` or the API.** Mastra 1.89 stores an application's own metrics, but its Studio has no page for them (Mastra's docs: "Custom metrics are available to view in the Mastra platform, not Studio"). The full catalog with descriptions and labels is `src/observability/metrics.ts`.

| Area | Metrics |
|---|---|
| Voice | `voice_first_audible_ms` and `voice_interruption_to_silence_ms` (measured in the browser), `voice_speech_stop_to_model_audio_ms`, `voice_model_first_audio_ms`, `voice_transcription_ms`, `voice_response_ms`, `voice_session_ms` |
| Input | `voice_input` by decision and reason, `voice_input_ignored`, `voice_interruption`, `voice_suspected_false_interruption` |
| Confirmation | `confirmation` by code, reason and attempt, `readback`, `confirmation_on_screen` |
| Harness | `grounding`, `tool_call`, `tool_ms`, `context_build_ms`, `context_characters`, `context_facts`, `context_tools` |
| Form | `form_question`, `form_record_added`, `form_branch`, `form_changed_elsewhere` |
| Database | `app_command` (conflicts are `STALE_REVISION`), `app_operation_ms`, `app_reconciliation`, `db_transaction_ms`, `db_connection_wait_ms` |
| AI usage | Mastra's token metrics, `transcription_tokens` |

How to read them:
- `confirmation` counts decisions. One user turn can cause two: one when it arrives and one if the model then calls the tool.
- **Suspected** false interruption: sound cut the assistant off and the input gate then rejected it. Nobody listened to it. There is no metric for verified ones.
- Labels are fixed words. IDs are only in traces and logs.
- Use the `aggregate` endpoints for numbers. Paging through the plain `/metrics` list skips and repeats rows with the same timestamp (seen: 1,279 distinct of 1,284).

## Logs

```json
{ "level": "warn", "message": "confirmation.rejected", "traceId": "...", "spanId": "...",
  "data": { "event": "confirmation.rejected", "channel": "voice", "code": "UNCERTAIN", "reason": "hedge",
            "attempt": "1", "fieldId": "parties.contact_is_person_1", "sectionId": "setup", "applicationRevision": 3 } }
```

Opening an entry in Studio leads to its trace. Event names are listed in `vocabulary.ts`. After 20 equal entries in a minute the rest is counted and reported once as `telemetry.suppressed`.

Mastra's own messages are free text and can quote tool arguments. Only their level, error ID, error class and status code are kept, as `mastra.framework`; routine ones are dropped. To read the originals while debugging with fictional data, start with `OBSERVABILITY=off`.

## Privacy

Everything is **rebuilt from an allowlist** before it reaches an exporter or the database. Nothing is searched for and blacked out, because health information in free text cannot be recognized reliably.

- Never copied: input and output of any span, request context, instructions, tool arguments and results, error messages and stacks, thread and resource IDs.
- Codes must be in the vocabulary. Anything else is stored as `unlisted`, so a name in a code field by mistake is not kept.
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
| Cost of voice calls | Mastra's estimate returns nothing for `gpt-realtime-2.1`, so Studio shows "Not priced". No own estimate is made |
| Complete input tokens of silent replies | OpenAI reports 0 input tokens for replies without audio. Marked `usageIncomplete` |
| What the web app does | Next.js is another process, and only one can use the DuckDB file. A change on screen appears in the call as `application.changed`, without its own transaction |
| Questions left for the screen after several failed tries | The conversation emits no event for it. See below |
| On-screen confirmation of saved applications | Happens in the web app. `confirmation_on_screen` covers only the first-name test |
| Scores of Mastra scorers | Refused like comments. TASK-005 needs a checked way in for the number without its explanation |

## Adding TASK-003D.2

Checked against its uncommitted files on 2026-12-16: every shared file merges without a conflict. After the merge:

1. **New reason codes** show up as `unlisted` until they are added to `vocabulary.ts`, or registered at start:
   ```ts
   registerVocabulary({ codes: ["collecting_part"], events: ["structured.progress"] });
   ```
2. **New event kinds** in `record()` are ignored in voice traces until they are registered. The data still passes the allowlist:
   ```ts
   registerEvent("structured", (e) => ({ event: "structured.progress", data: { status: String(e.status) } }));
   ```
   Candidates: `structured`, `revision`, `interruption`, `application_change_notice`.
3. **New data**, such as confirmation attempts or group members, needs an entry in `FIELDS` (`sanitization.ts`). Allow a number, a fixed word or a strict ID format. Never free text.
4. **New browser metrics** (`sound_held`, `sustained_speech`, ...) need a name in `metrics.ts` and a line in `VoiceRecorder.clientMetric`.
5. **Left for the screen:** one `record({ kind: "question", status: "left_for_screen", ... })` in `countFailure`, and that word in the vocabulary.
6. The test "has every code of the real conversation in its vocabulary" finds codes that were forgotten, for the steps it plays.

## Problems

| What you see | What to do |
|---|---|
| "Observability is off for this run" | Another server uses the file, or it is damaged. Stop the other one, or `npm run obs:clear -- --yes` |
| "Another development server instance is already running" | The old `mastra dev` is still stopping. Wait a few seconds |
| "N events could not be recorded" | Storage did not keep up or failed. The application is not affected |
| Traces but no metrics | Check the period at the top of the page |
| `unlisted` | A code is missing in `vocabulary.ts` |
| The web app refuses changes with `CROSS_ORIGIN` | `APP_ORIGINS` must be exactly the address in the browser |

## Results, 2026-12-16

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
