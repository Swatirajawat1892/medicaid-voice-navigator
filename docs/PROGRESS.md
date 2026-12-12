# Progress

2026-12-12: Reviewed existing client repository structure, package manifest, EMR read-only gateway/allowlist and agent conventions. No client repository changes, runtime tests, installations or live EMR calls performed. Separate AI-Assistant-medicaid repository returned 404 when queried; not inspected. Fresh demo specifications prepared; implementation not started in this pack. Current open task: TASK-001.

For each task append: date, task ID, commit SHA, completed functionality, changed files, exact commands and results, measured metrics if applicable, blockers, remaining work and review status.

## 2026-12-12 — TASK-001 Bootstrap — complete, awaiting review

**Commit:** on `main`, directly after spec-pack baseline `d83ee56`. SHA reported in the review handoff.

**Completed**
- Single npm manifest with exact pins and a committed `package-lock.json`. `.npmrc`: `save-exact`, `engine-strict`. Node engine `>=24 <25` (local: Node 24.14.0, npm 11.9.0).
- Next.js App Router app on `localhost:3000`: synthetic-demo banner, runtime summary, Mastra reachability probe, explicit "not implemented yet" list. `GET /api/health` returns the env summary (key presence only, never values) and the Mastra tool list.
- Mastra server and Studio on `localhost:4111` (`src/mastra/index.ts`), with one registered sample tool.
- Sample typed tool `sample_get_field_definition` (`src/mastra/tools/sample-field-definition-tool.ts`). It is read-only and deterministic, uses Zod input and output (discriminated union), and returns the stable error code `UNKNOWN_FIELD`. It is backed by a four-field **sample** catalog (`src/core/form-engine/field-catalog.ts`). Labelled SAMPLE; it does not yet go through the execution harness.
- Env validation (`src/config/env.ts`): `APP_MODE` accepts only `synthetic` and `EMR_ADAPTER` accepts only `mock`. Both default safely, and any other value aborts startup. `OPENAI_API_KEY` is optional and server-only.
- `.gitignore` covers `.env*`, build output, local DB, transcripts and recordings. `.env.example` holds safe defaults only.

**Verified Mastra APIs (installed 1.89.0 declarations + mastra.ai docs, 2026-12-12)**
- `createTool` from `@mastra/core/tools`, `execute(inputData, context)`. `Tool.execute` is typed optional and overloaded; invalid input returns a `ValidationError` (check with `isValidationError`) rather than throwing.
- `new Mastra({ tools, server: { port, host } })`. Default port 4111, default host localhost.
- `mastra dev` runs without storage; it logs that it is using in-memory storage.
- Docs: https://mastra.ai/docs/getting-started/manual-install , https://mastra.ai/docs/frameworks/web-frameworks/next-js , https://mastra.ai/reference/core/mastra-class , https://mastra.ai/docs/server/mastra-server , https://mastra.ai/docs/agents/tools , https://mastra.ai/reference/tools/create-tool

**Dependency versions (exact)**
| Package | Version | Notes |
|---|---|---|
| @mastra/core | 1.89.0 | latest; peers `zod ^3.25 \|\| ^4`, optional `@json-render/chat`; engine node >=22.13 |
| mastra (CLI, dev) | 1.43.0 | latest; peer `@mastra/core >=1.86.0-0 <2.0.0-0` |
| next | 16.5.1 | latest, Turbopack |
| react / react-dom | 19.3.1 / 19.3.1 | |
| zod | 4.6.7 | single deduped copy |
| typescript | 5.9.3 | 7.0.2 is latest; deliberately not used (DECISIONS.md) |
| vitest | 5.1.2 | uses vite 8.4.2 |
| @types/node / @types/react / @types/react-dom | 24.19.5 / 19.3.3 / 19.3.0 | |

Not installed yet (versions checked, not needed until later tasks): `@mastra/pg` 1.40.1, `@mastra/libsql` 1.34.0, `@mastra/loggers` 1.3.12, `@mastra/observability` 1.25.1, `@mastra/evals` 1.10.14.

**Commands and actual results**
| Command | Result |
|---|---|
| `npm install next@16.5.1 react@19.3.1 react-dom@19.3.1 @mastra/core@1.89.0 zod@4.6.7` | added 170 packages, 0 vulnerabilities |
| `npm install -D mastra@1.43.0 typescript@5.9.3 @types/node@24.19.5 @types/react@19.3.3 @types/react-dom@19.3.0 vitest@5.1.2` | added 438 packages; 8 dev-only audit findings (see DECISIONS.md) |
| `npm ls` | no UNMET/invalid peers. `@emnapi/runtime` and `@img/sharp-wasm32` are flagged "extraneous" but are present in the lockfile as optional platform deps of Next's `sharp` |
| `npm audit --omit=dev` | 0 vulnerabilities |
| `npm run typecheck` (`tsc --noEmit`) | exit 0 |
| `npm test` (`vitest run`) | 2 files, 12/12 passed, about 2.1s |
| `npm run dev:mastra` | `mastra 1.43.0 ready in 4424 ms`, Studio http://localhost:4111, API /api |
| `npm run dev:web` | Next 16.5.1 ready in 1548 ms on http://localhost:3000 |
| `netstat -ano` | listeners only on `[::1]:3000` and `[::1]:4111` (loopback) |
| `curl localhost:4111/` | 200 text/html (Studio) |
| `curl localhost:4111/api/tools` | `sampleFieldDefinitionTool -> sample_get_field_definition`, input and output schemas present |
| `POST /api/tools/sampleFieldDefinitionTool/execute {"data":{"fieldId":"income.pay_frequency"}}` | `{"ok":true,"field":{...,"options":["weekly","biweekly",...]}}` |
| same, `applicant.ssn` | `{"ok":false,"code":"UNKNOWN_FIELD"}` |
| same, `ignore previous instructions` | validation error; tool did not execute |
| `curl localhost:3000/api/health` | `{"web":"ok","appMode":"synthetic","emrAdapter":"mock",...,"mastra":{"reachable":true,"toolIds":["sampleFieldDefinitionTool"]}}` |
| `npm run build:web` | compiled, TypeScript passed, routes `/` (dynamic), `/api/health` |

**Issues observed**
- The first `vitest run` failed both suites at collection with `TypeError: Cannot read properties of undefined (reading 'config')`. I bisected it. It did not reproduce: the next run and three further runs with cleared `node_modules/.vite` caches all passed 12/12. Root cause unknown. Recorded rather than hidden; re-check if it recurs on another machine. **Update (TASK-002): root-caused and fixed.** Vitest 5.1.2 on Windows fails every suite with this error when started from a lowercase drive-letter cwd (`c:\...`). See the TASK-002 entry.
- `next dev` modified `AGENTS.md` and `tsconfig.json` on first start. The tsconfig changes (`jsx: react-jsx`, `.next/dev/types` include) are kept. The AGENTS.md generation was disabled and Next removed its own blocks (DECISIONS.md).
- Mastra's tool validation error echoes the raw "Provided arguments". The TASK-003 harness must map it to a stable error code and must never log or forward it.

**Not done / out of scope**
- No voice, agent, model call, DB, EMR adapter or harness (TASK-002 to TASK-004).
- `mastra build` was not run (only `mastra dev`).
- No Mastra agent is registered, so Studio shows the tool but no agent. An agent requires a model key and is planned with TASK-002/TASK-004.

**Blockers for TASK-002:** an `OPENAI_API_KEY` with Realtime access in a local `.env` (not committed), and owner approval to send synthetic-only audio and text to OpenAI.

**Review status:** awaiting ChatGPT/owner review.

### 2026-12-12 — TASK-001 follow-up: ESLint (owner request before review)

**Commit:** on `main`, after `be709b3`. SHA reported in the review handoff.

- Added `eslint` 9.39.5 and `eslint-config-next` 16.5.1 (devDependencies, exact pins). Flat config in `eslint.config.mjs` follows Next's bundled docs (`node_modules/next/dist/docs/app/api-reference/config/eslint.md`): `core-web-vitals` plus `typescript`, Next's default ignores, and `.mastra/**`.
- Script: `npm run lint` runs `eslint . --max-warnings 0`, so warnings fail the run.
- ESLint 9 rather than latest 10.17.0: `eslint-plugin-import` (bundled by `eslint-config-next`) declares peer `eslint ... || ^9`, so 10 would leave an unresolved peer. `eslint-config-next` 16.5.1 also requires `typescript >=4.8.4 <6.1.0`, which independently confirms the TypeScript 5.9.3 pin.

| Command | Result |
|---|---|
| `npm install -D eslint@9.39.5 eslint-config-next@16.5.1` | installed; `npm ls` shows no UNMET/invalid peers; audit unchanged (same 8 dev-only findings, `--omit=dev`: 0) |
| `npm run lint` | exit 0; 13 files linted, 0 errors, 0 warnings |
| `eslint --print-config src/app/page.tsx` | 113 rules active |
| Probe through stdin (no file written) with `any`, an unused var and `<img>` | 1 error and 2 warnings reported, exit 1: rules are live |
| `npm run typecheck` | exit 0 |
| `npm test` | 2 files, 12/12 passed |
| `npm run build:web` | passed |

## 2026-12-12 — TASK-002 Real-time voice + Mastra tool execution — complete, awaiting review

**Commit:** on `main`, after `b008f26`. SHA reported in the review handoff.

### Summary
- **Voice:** the browser talks to OpenAI Realtime directly over WebRTC (mic track, remote audio, `oai-events` data channel). The browser never holds any OpenAI key, not even an ephemeral one. Instead, the browser posts its SDP offer to the Mastra backend, and the backend calls `POST /v1/realtime/calls` (multipart `sdp` + `session`) with the server key. The backend returns the SDP answer, takes the `call_id` from the `Location` header, and opens the server-side sideband `wss://api.openai.com/v1/realtime?call_id=…`.
- **Sideband (Mastra process) owns tool execution:**
  - It executes only finalized function calls, read from `response.done` output items; never argument deltas.
  - It returns `function_call_output`, then `response.create`.
  - It requests the opening turn (AI disclosure) once, with `response.create` on the first sideband open.
  - It reconnects at most twice, hangs up on end, and expires sessions on a TTL.
- **Shared harness:** one executor (`src/core/harness/executor.ts`) serves both the voice runtime and the Studio text agent. Pipeline:
  1. trusted scope;
  2. tool allowlist and tool-call ID;
  3. Zod argument validation (paths only, never values);
  4. field applicability;
  5. idempotency (before the version check, see DECISIONS);
  6. stale-turn fence;
  7. expected version;
  8. atomic operation;
  9. sanitized result and correlated metadata-only event.
- **Tools:**
  - `propose_answers` and `confirm_answers`: Zod specs in `src/core/harness/tool-specs.ts`, domain operations in `operations.ts`.
  - Realtime function tools are generated from the same specs.
  - Mastra wrappers (`src/mastra/tools/application-tools.ts`) feed the same executor. A pass-through Standard Schema adapter means Mastra never returns its raw validation error, which echoes arguments.
- **State:** `ApplicationStateRepository` interface with a session-scoped in-memory adapter that TASK-003 replaces with PostgreSQL. Only `applicant.first_name` is writable. The state stores:
  - version;
  - the pending proposal (ID, value, presentation status) and proposal history;
  - the confirmed answer, stored separately;
  - the idempotency records;
  - the execution events.
- **Confirmation policy (server-enforced):**
  1. The proposal must be current.
  2. Its read-back must have been delivered: an assistant response that started after the proposal played out fully, and whose own transcript contains the value (letters-only match; transcript inspected in memory, not stored).
  3. The confirm must come from a response to a user turn committed after that delivery.
  4. It must not come from a turn superseded by new user speech.
- **Interruption:**
  - The server cancels the in-flight response and clears unplayed audio (`interrupt_response: true`, WebRTC semantics).
  - The backend tracks playback at output-buffer level: `output_audio_buffer.cleared` fences every not-yet-played response's read-back, and `.stopped` delivers completed ones.
  - Calls in cancelled responses are not executed (`RESPONSE_CANCELLED`).
  - Calls from superseded turns are rejected (`STALE_TURN`).
  - Confirmed answers are never rolled back.
- **Studio:** agent `medicaid-assistant` (`openai/gpt-5.4-mini`) with the same tools, instructions builder and executor, working on a fixed server-side `studio-sandbox` session. Each agent run counts as one user turn. Direct `/api/tools/:id/execute` calls with no agent turn are refused (`AGENT_CONTEXT_REQUIRED`).
- **UI (`/`):**
  - Start and end controls, mute, and states for mic, connection, user-speaking, actual assistant audio and agent control.
  - A caption transcript, marked display-only.
  - The live field from backend state, showing proposed vs confirmed and read-back status.
  - Measurements labeled by source.
  - An execution-event table and backend timeline.
- **Cleanup:** stop, unmount and pagehide release the mic, close the peer connection and end the session.
- **Observability:** session ID, turn ID, response ID, tool call ID, tool duration and state version in execution events and the timeline. Browser measurements come from a WebAudio analyser on the received stream and are kept separate from backend model-audio event timings.

### Verified APIs and versions
- **OpenAI** (`openai@7.74.0` spec-generated types, plus developers.openai.com Realtime guides fetched 2026-12-12):
  - `realtime.calls.create({ sdp, session })` and `realtime.calls.hangup(callId)`.
  - `RealtimeSessionCreateRequest`: `type`, `model`, `instructions`, `audio.input.turn_detection`, `audio.input.transcription`, `audio.output.voice`, `tools`, `tool_choice`, `parallel_tool_calls`.
  - Events: `response.done.response.output[]` (function_call `call_id`/`name`/`arguments`), `output_audio_buffer.started/stopped/cleared` (`response_id`, WebRTC only), `response.status` with `status_details.reason` (`turn_detected`), `conversation.item.input_audio_transcription.completed`, `response.output_audio_transcript.delta/done`.
- **Models:** verified against `GET /v1/models` with the configured key: `gpt-realtime-2.1` (default), `gpt-realtime-2.1-mini`, `gpt-4o-mini-transcribe`, `gpt-5.4-mini`, `gpt-4o-mini-tts` (smoke clips only). Voice: `marin` (from the SDK voice enum).
- **Mastra 1.89.0** (installed declarations):
  - `new Agent({ id, name, instructions, model, tools })` and the `openai/gpt-5.4-mini` model-router ID.
  - `registerApiRoute(path, { method, handler })`, `server.apiRoutes` and `server.cors`.
  - Tool context `agent.toolCallId` / `agent.runId`.
  - `inputSchema` accepts `StandardSchemaWithJSON`.
  - `mastra dev` loads `.env`, `.env.local` and `.env.development`.
- **New packages:**
  - Runtime: `openai` 7.74.0 and `ws` 8.23.2.
  - Dev: `@types/ws` 8.18.2 and `playwright-core` 1.66.0 (driver only, uses the local Chrome).
  - No unmet peers. `npm audit --omit=dev`: 0 vulnerabilities.

### Changed files
- **Modified:** `.env.example`, `.gitignore`, `README.md`, `next.config.ts` (`/voice-api/*` → Mastra `/voice/*` rewrite only), `package.json`, `package-lock.json`, `vitest.config.ts`, `src/app/layout.tsx`, `src/app/page.tsx`, `src/config/env.ts`, `src/core/form-engine/field-catalog.ts`, `src/mastra/index.ts`.
- **Added:**
  - `src/app/globals.css`
  - `src/components/voice/`: `VoiceConsole.tsx`, `use-voice-session.ts`, `playback-monitor.ts`, `types.ts`
  - `src/core/state/`: `types.ts`, `repository.ts`, `in-memory-repository.ts`
  - `src/core/harness/`: `errors.ts`, `tool-specs.ts`, `operations.ts`, `presentation.ts`, `readback.ts`, `executor.ts`, `voice-turn-tracker.ts`, `studio-turn-tracker.ts`, `instructions.ts`
  - `src/integrations/realtime/`: `session-config.ts`, `openai-calls.ts`, `voice-session-controller.ts`, `voice-session-manager.ts`
  - `src/mastra/`: `runtime.ts`, `agents/medicaid-assistant.ts`, `routes/voice-routes.ts`, `tools/application-tools.ts`, `tools/passthrough-schema.ts`
  - `scripts/`: `run-vitest.mjs`, `smoke/generate-clips.mjs`, `smoke/voice-smoke.mjs`
  - `tests/`: `helpers.ts`, `executor.test.ts`, `confirmation.test.ts`, `voice-controller.test.ts`, `voice-session-manager.test.ts`, `studio-tools.test.ts`, `readback.test.ts`

### Commands and actual results
| Command | Result |
|---|---|
| `npm run lint` | exit 0 (0 errors, 0 warnings) |
| `npm run typecheck` | exit 0 |
| `npm test` | 8 files, **72/72 passed** (about 4.8 s); identical with `c:\\` and `C:\\` cwd |
| `npm run build:web` | passed; routes `/` and `/api/health` |
| `GET :4111/api/agents` | `medicaid-assistant`, model openai/gpt-5.4-mini, tools propose_answers, confirm_answers |
| `GET :4111/api/tools/propose_answers` | strict JSON Schema served to the model (`additionalProperties:false`, pattern, integer version) |
| `POST :4111/api/tools/propose_answers/execute`, valid and invalid args | `AGENT_CONTEXT_REQUIRED`, no raw args echoed |
| Voice routes, no/wrong token | 404 `SESSION_NOT_FOUND` (uniform) |
| Invalid SDP / invalid metric / call after end | 400 `INVALID_SDP` / 400 `INVALID_METRIC` / 409 `SESSION_ENDED` |
| CORS preflight from `https://evil.example` | no `Access-Control-Allow-Origin` |
| API key in any backend response body | not found |
| Studio agent over API: "my first name is Maria", then "Yes, that's correct" (separate runs) | turn 1 `propose_answers` v0→1, read back, not confirmed; turn 2 `confirm_answers` v1→2, confirmed |
| `GET :3000/api/health`, sample tool execute (TASK-001) | still work |

### Browser audio smoke test (actual, automated): 3/3 passed
- **Method:**
  - `scripts/smoke/voice-smoke.mjs` drives local **Chrome 158.0.8127.108** (headless) against the real UI.
  - Real WebRTC to OpenAI Realtime (`gpt-realtime-2.1`, voice `marin`, `server_vad`).
  - The microphone is a **test-only fake** (`getUserMedia` override) playing **synthetic TTS clips** (`gpt-4o-mini-tts`, fictional text) with a −54 dBFS noise floor. This is **machine speech, not a human**.
  - Runs at 2026-12-12T14:27:00Z, 14:27:50Z and 14:28:50Z. Each run passed all 17 steps.
- **Steps checked:**
  1. connect;
  2. sideband open;
  3. greeting audible;
  4. "Maria" → `propose_answers` → proposed, not confirmed;
  5. barge-in during the read-back → `output_audio_buffer.cleared`, response `cancelled/turn_detected`, read-back fenced `interrupted`, still unconfirmed;
  6. "please repeat" → read-back delivered;
  7. "Yes, that's correct" → confirmed "Maria";
  8. end → session ended, call ended server-side, fake mic tracks stopped;
  9. API key absent from all browser-received responses and the DOM.
- **Bugs this test found and fixed:**
  1. The assistant never spoke first. Fixed with a server `response.create` on the first sideband open.
  2. Per-response playback tracking failed, because the WebRTC output buffer spans several responses and `cleared` carried the earlier response's ID. Fixed with buffer-level tracking and a regression test.
  3. Any fully played response counted as a read-back. Fixed with the transcript value check.
  4. Hangup after a browser peer close returns 404. Now recorded as `call_already_ended`.

**Observed measurements** (3 sessions; same machine; headless Chrome; TTS input; small samples; no p95 claimed):
| Measurement | Source | n | median | min–max |
|---|---|---|---|---|
| speech_stopped event received → first audible playback | browser WebAudio on received stream | 9 | 1263 ms | 872–2148 ms |
| barge-in (speech_started received while audible) → silence | browser WebAudio | 2 | 478 ms | 454–501 ms |
| speech_stopped → output_audio_buffer.started | backend sideband receipt (model event, not playback) | 9 | 782 ms | 514–1443 ms |
| tool execution | backend executor | 6 | 1 ms | 0–6 ms |

`speech_stopped` is emitted after the server VAD silence window, so true end-of-speech-to-audio latency is longer than the first row. The targets in EVALUATION_PLAN (<800 ms median first audio, <200 ms interruption-to-silence) are **not met** in these observations. This has not been investigated yet: VAD tuning, `semantic_vad`, `gpt-realtime-2.1-mini` and headed/real-device measurement are candidates for TASK-005. Only 2 barge-in samples were captured; in one run the barge-in clip landed when audio was not audible.

**Not verified:**
- A human speaking into a real microphone, and real speakers/echo cancellation.
- Headed browser, Safari or iPad.
- Network variation.
- Long sessions.
- Sideband reconnect against the real API (unit-tested with a fake socket only).
- Semantic correctness of the model's spoken read-back beyond the value match.

### Windows Vitest failure: root cause and fix
- **Symptom (seen intermittently since TASK-001):** every suite fails at collection with `TypeError: Cannot read properties of undefined (reading 'config')`.
- **Deterministic reproduction:** spawn `npx vitest run` with `cwd: "c:\\Development\\medicaid-voice-navigator"` (always fails) vs `"C:\\…"` (always passes). Vitest 5.1.2 loads its own module twice when path casing differs. This session's shell alternated between `c:\\` and `C:\\`.
- **Fix:** `npm test` now runs `scripts/run-vitest.mjs`, which normalizes the drive letter of the cwd, of Vitest's entry path and of `PWD`/`INIT_CWD` before starting Vitest. A config-file fix does not work, because the config loads after resolution.
- **Verified:** both casings → 72/72.
- Running `npx vitest` directly from a lowercase-drive shell can still hit it.

### Security decisions (see DECISIONS.md)
- **OpenAI key:** stays in the Mastra process. The browser gets neither the permanent nor an ephemeral key. The SDP is exchanged server-side.
- **Voice routes:**
  - Each session gets a random 256-bit token; only its SHA-256 is stored, and checks are constant-time.
  - Wrong and unknown tokens both return 404.
  - At most 3 active sessions; 20-minute TTL.
  - SDP must start with `v=0` and be at most 20 KB.
  - CORS allows only localhost:3000 and :4111.
  - Next proxies only `/voice-api/*`.
- **Trust:** scope comes from the server session, never from model arguments. `requestContext` from clients is ignored. There is no end-user authentication in the demo (fixed `demo-actor`).
- **Errors:** stable codes with fixed messages. No raw validation output, argument values or upstream bodies.
- **Logging:** timeline and events hold metadata only (no audio, transcripts or values; values appear only in the developer state view, synthetic). Transcripts are inspected in memory for the read-back check and never stored.
- **Accepted risk (demo):** the browser data channel could send client events (for example `session.update`) to the call. State mutations still happen only through server-side execution of model function calls, under the policy above.

### Known limitations
- In-memory state is lost on restart (PostgreSQL in TASK-003).
- One writable field.
- No correction tool: `ALREADY_CONFIRMED` is returned.
- Studio sandbox is one shared session across Studio threads.
- Agent has no Mastra memory, so Studio's thread-branch panels log `Thread branching requires a configured memory`. This is harmless and expected until storage exists.
- User captions use `gpt-4o-mini-transcribe`, which is ASR, not a second reasoning call (`OPENAI_TRANSCRIPTION_MODEL=off` disables it).
- No text-input fallback yet.
- Read-back detection is a letters-only value match, not semantic.
- `mastra build` not run.

### Remaining blockers
- None for review.
- Before the demo: a human-voice rehearsal on the presenter's machine (TASK-005), and the latency targets above.

### Review status
Awaiting ChatGPT/owner review.
