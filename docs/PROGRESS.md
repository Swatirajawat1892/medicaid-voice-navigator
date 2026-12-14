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

## 2026-12-12 — TASK-002.1 Caption accuracy, playback sync, confirmation hardening — complete, awaiting review

**Commit:** on `main`, after `0681a9c`. SHA reported in the review handoff.

**Input:** human microphone testing passed 19 of 20 manual scenarios; network recovery is untested. Three issues were reported: captions ran ahead of audio; user captions came back in Chinese or Punjabi script; short fragments and hesitations were mistranscribed. The WebRTC architecture and the Realtime model (`gpt-realtime-2.1`) are unchanged.

### A. Transcription comparison (actual results)
**Method:** `scripts/eval/transcription-eval.mjs` streams 16 **synthetic TTS fixtures** into real Realtime sessions over WebSocket. It uses the same server VAD and transcription path as the app (`gpt-realtime-2.1` session, `server_vad`, auto-responses off), with PCM16 24 kHz audio, a −54 dBFS noise floor and 2× real-time pacing.
- **Fixtures:** short answers (yes, no, yeah, correct, mm-hmm, a bare "Uh."), names (Maria, Priya, Gurpreet, Oluwaseun), spelled names (Siobhan, Harpreet), and hesitations with real pauses of 700–900 ms.
- **Accents:** "Indian English" and "Punjabi-influenced" fixtures use **TTS voice instructions, not real speaker recordings**. No human recordings were available.
- **Metrics:** WER (fillers ignored, mm-hmm variants unified), name letters correct, unexpected-script outputs, VAD turns per fixture, and commit→transcript latency.

Run 1 (started 2026-12-12T15:12:36.131Z) used an earlier scoring version; reps 1–2 (started 2026-12-12T15:16:34.394Z) use the final scoring.

| Config | mean WER (run 1 / rep 1 / rep 2) | exact fixtures (rep 1 / rep 2) | names correct | unexpected-script outputs (run 1 / rep 1 / rep 2) | transcript latency median / max (rep 1, rep 2) |
|---|---|---|---|---|---|
| gpt-4o-mini-transcribe, no prompt (previous default) | 0.19 / 0.10 / 0.08 | 12/16 / 13/16 | 5–6/7 | **2 / 2 / 1** | 351/574, 355/751 ms |
| gpt-4o-mini-transcribe + domain prompt | 0.08 / 0.02 / 0.02 | 14/16 / 14/16 | 6/7 | 0 / 0 / 0 | 363/539, 349/751 ms |
| gpt-4o-transcribe, no prompt | 0.02 / 0.03 / 0.03 | 13/16 / 13/16 | 6/7 | 0 / 0 / 0 | 347/1300, 592/1243 ms |
| gpt-4o-transcribe + domain prompt (**chosen**) | 0.09 / 0.02 / 0.02 | 14/16 / 14/16 | 6/7 | 0 / 0 / 0 | 496/732, 436/850 ms |

**Wrong-script outputs reproduced** (mini, no prompt), matching the human report:
- `"Uh."` → `"啊"` (Han);
- `"Um, my first name is… uh, Anjali."` (Indian accent) → `"Um, my first name is... | अ अंजली"` (Devanagari);
- `"Uh, … yes, that's right."` → `"Á! | Yes, that's right."`

**Remaining errors across all configs:**
- "Oluwaseun" → "Oluwasun" / "Oluwasin";
- spoken "Harpreet." → "Heartbreak." (the spelled letters were correct);
- once, the spelled "S" → "F".

**VAD segmentation** (chosen transcription; provider effective defaults observed: `threshold 0.5, prefix_padding_ms 300, silence_duration_ms 500`):
- **500 ms:** "No, that's wrong" and both hesitation fixtures split into 2 turns, and so did the spelled names (name, pause, letters).
- **800 ms:** fixes "No, that's wrong" only; pauses of 700–900 ms still split; adds 300 ms to every end of turn.
- **`semantic_vad` auto:** produced **no commit** within 3 s of trailing silence on 8/16 fixtures in this harness. Inconclusive; not adopted.

**Decision:** keep 500 ms, and handle split replies in confirmation evidence (see D).

### B. Caption lifecycle (`src/components/voice/caption-model.ts`, pure reducer)
- **Received vs displayed:** received text (deltas and done) is stored separately from displayed text. Generated text is never shown before playback; the developer "raw generated text" toggle shows it with a "may include words never played" note.
- **Reveal:** captions are keyed by response ID and item ID, and revealed only while **local playback is audible** (WebAudio monitor) at ~15 chars/s, at word boundaries, labeled "speaking · captions approximate". There is no word-level timing over WebRTC, so no exact sync is claimed. Audio is never delayed.
- **Spoken:** a caption becomes "spoken" only after `output_audio_buffer.stopped` **and** local silence (1.5 s fallback).
- **Interrupted:** `output_audio_buffer.cleared`, `conversation.item.truncated` or a cancelled `response.done` sets "interrupted · rest not played". The text freezes, and the response and item IDs are fenced, so late deltas or done events cannot resurrect it.
- **User captions:** placeholder at commit, then partial, final or failed. Wrong-script or low-confidence text is **flagged "uncertain transcription (…)"** with the text kept.

### C. Preserved behavior (re-run real-audio smoke tests)
**Method:** Chrome 158 headless, real WebRTC to OpenAI, test-only fake mic with synthetic TTS. **This is machine speech, not human.** The local dev servers were already running from the owner's manual testing, hot-reloaded with this change; the effective config (`/api/health`) was `gpt-4o-transcribe`, `server_vad`.

| Scenario | Runs | Result |
|---|---|---|
| main: greeting → name → barge-in on the read-back → re-ask → "yes" → end | 7 (15:29Z–15:38Z) | 6 × 21/21; 1 × 20/21 (below) |
| negative: read-back delivered → "No, that's not right." → still unconfirmed → on-screen Confirm | 1 | 13/13 |
| greeting-bargein: interrupt the greeting 1.5 s in | 3 | 3/3; caption "interrupted · rest not played" |

**New checks that passed:**
- The greeting caption 400 ms into playback showed 3 chars vs 95 when complete, so text no longer precedes audio.
- The finished greeting was labeled "spoken".
- The interrupted read-back caption was marked in the UI.
- All 7 confirmations executed with evidence `utterances:affirmative:affirmative`.
- No old response resumed after an interruption.
- No regression in propose and confirm transitions.

**Findings during the runs:**
1. **Live false-confirmation attempt blocked.** In a test run whose clips overlapped ("Okay, sorry about that. Please go ahead and repeat it." + "Yes, that's correct." merged into one VAD turn), the model called `confirm_answers`. The server rejected it with `CONFIRMATION_EVIDENCE_UNCERTAIN` (reason `hedge`), and the field stayed unconfirmed. This was a smoke-test sequencing flaw, since fixed (the test now waits for a new read-back after the request); its report file was overwritten by the re-run, so details are from the console output recorded in this session.
2. **One unexplained caption-label failure** (run t21-3). Server VAD fired `speech_started` at 8.2 s with no clip playing (noise floor only) and cleared the greeting. At 9.9 s the greeting caption still read "speaking"; it showed "interrupted" by the end of the run. This did not reproduce in 7 later runs, including 3 targeted greeting barge-ins. In those, the browser data channel received `output_audio_buffer.cleared` and `conversation.item.truncated` 12 ms after `speech_started`, and the caption was interrupted correctly. The harness now records data-channel event types (no text) for diagnosis.
3. In the negative run the model itself did not attempt a confirm after "no". Server rejection of a confirm after a negative or ambiguous reply is proven by unit tests, and live only by finding 1.

**Measurements** (7 main runs; observed; synthetic speech; headless; one machine; no p95 claimed):

| Measurement | Source | n | median | min–max |
|---|---|---|---|---|
| speech_stopped received → first audible playback | browser WebAudio | 24 | 1026 ms | 667–1998 ms |
| barge-in (speech_started while audible) → silence | browser WebAudio | 8 | 281 ms | 195–778 ms |
| speech_stopped → output_audio_buffer.started | backend sideband (model event, not playback) | 26 | 764 ms | 74–3332 ms |
| tool execution (excl. transcript wait) | backend | 14 | 0 ms | 0–6 ms |

Compared with TASK-002 (first audible median 1263 ms, n=9; barge-in 478 ms, n=2), these are lower, but samples are small, so this is not a demonstrated improvement. The targets (first audio below 800 ms, interruption below 200 ms) are still **not met**.

### D. Confirmation hardening
- **Evidence is server-derived, never from the model:**
  - voice: the user's own transcribed turns since the delivered read-back, all combined (VAD splits);
  - Studio: the user's own last message;
  - or the on-screen **Confirm "…"** button (`POST /voice/sessions/:id/confirm`, `ui_click`).
- **Classifier (deterministic, no LLM call, `src/core/harness/confirmation-evidence.ts`):**
  - **affirmative:** yes, yeah, yep, correct, that's right, exactly, …
  - **negative:** any negation (no, not, wrong, isn't, …) → `CONFIRMATION_NOT_AFFIRMATIVE`;
  - **uncertain:** questions, hedges (wait, actually, sorry, repeat, …), "okay", "mm-hmm", "sure", more than 12 words, empty, missing or failed transcript, wrong script, low confidence → `CONFIRMATION_EVIDENCE_UNCERTAIN`. The model is told to ask for a clear yes or no, or for the on-screen button.
- **Timing:** confirmation waits up to 3 s for the transcript; tool calls run on their own queue; the stale-turn check is computed after the wait. Execution events record a metadata-only `evidence` summary (for example `utterances:negative:negation`).
- **Live Studio check** (`gpt-5.4-mini`): "my first name is Priya" → proposed; "okay sure" → the model asked for a clear yes (no call); "Yes, that's correct." → `confirm_answers` executed with evidence extracted from Mastra's real message format.

### Changed files
- **Added:**
  - `src/core/transcript/quality.ts`
  - `src/core/harness/confirmation-evidence.ts`
  - `src/components/voice/caption-model.ts`
  - `scripts/eval/transcription-eval.mjs`
  - `docs/HUMAN_TESTING.md`
  - `tests/transcript-quality.test.ts`
  - `tests/caption-model.test.ts`
- **Modified:**
  - Config and harness: `src/config/env.ts`, `src/core/harness/{errors,tool-specs,operations,executor,instructions}.ts`, `src/core/state/types.ts`
  - Voice runtime: `src/integrations/realtime/{session-config,voice-session-controller,voice-session-manager}.ts`
  - Mastra: `src/mastra/{runtime.ts,routes/voice-routes.ts,tools/application-tools.ts}`
  - UI: `src/components/voice/{use-voice-session.ts,VoiceConsole.tsx,types.ts}`, `src/app/globals.css`
  - Smoke scripts: `scripts/smoke/{generate-clips,voice-smoke}.mjs`
  - Tests: `tests/{helpers,confirmation,voice-controller,voice-session-manager,studio-tools}.test.ts`
  - Docs and config: `.env.example`, `README.md`, `docs/{PROGRESS,TASKS,DECISIONS}.md`

### Commands and results
| Command | Result |
|---|---|
| `npm run lint` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm test` | 10 files, **144/144 passed** |
| `npm run build:web` | passed |
| `node --env-file=.env scripts/eval/transcription-eval.mjs` (and `EVAL_REPS=2 SKIP_VAD=1`) | results above |
| `node --env-file=.env scripts/smoke/voice-smoke.mjs [--scenario=negative / greeting-bargein]` | results above |
| TASK-001 sample tool via `/api/tools/sampleFieldDefinitionTool/execute` | ok |

### Known limitations
- Caption timing is an estimate (~15 chars/s), not word-exact.
- The transcription evaluation is synthetic TTS only: no real accented speakers, no real noise, no Punjabi-language speech.
- Classifier word lists are English-only and conservative, so some real "yes" phrasings will be uncertain; the fallback is a re-ask or the on-screen button.
- The low-confidence threshold is calibrated on a tiny sample.
- If `OPENAI_TRANSCRIPTION_MODEL=off`, voice confirmation evidence is unavailable and only the on-screen Confirm works.
- Network recovery is untested; the browser does not re-establish WebRTC automatically.

### Remaining blockers
- None for review.
- Before the demo:
  - a human run of docs/HUMAN_TESTING.md, including H14 network recovery and Indian-English speakers;
  - latency targets.

### Review status
Awaiting ChatGPT/owner review.

## 2026-12-13/14 — TASK-002.2 Controlled voice input and background speech — complete, awaiting review

Trigger: human testing with a child babbling ("Mumma") in the room produced unintended low-confidence transcriptions ("Mara", "Lumi", "That's right", "My name is Johnson"…), the model inferred a name that was never given, and once said "I heard your name Scott" after "Let's start." Caption sync and natural interruption were working.

All audio below is **synthetic**: TTS of fictional text, TTS instructed to babble like a toddler (an approximation, not a real child), and programmatic room noise. No recordings of real people. Machine speech, not human testing.

### Verified provider behaviour (live probe `scripts/eval/realtime-probe.mjs`, smoke tests)
- `server_vad` with `create_response:false, interrupt_response:false`: speech_started/stopped, commit and input transcription still happen; no response is created until the server sends `response.create`.
- `audio.input.noise_reduction` `{type: near_field|far_field}` accepted (`session.updated` echoes it, `strength: 1`); `null` = off.
- `conversation.item.delete` on a user audio item: `conversation.item.deleted`, and a later response did not see the item (model answered "NO USER MESSAGE").
- `turn_detection: null`: manual `input_audio_buffer.commit` + `response.create` works; committing < 100 ms fails with `input_audio_buffer_commit_empty`.
- WebRTC via the **sideband**: `response.cancel` + `output_audio_buffer.clear` stop the assistant; the provider emits `output_audio_buffer.cleared` and truncates the assistant item itself (`conversation.item.truncated` 6 ms later). Push-to-talk: with the browser track disabled outside the press, `input_audio_buffer.clear` at press and `commit` at release worked over WebRTC (unheld background babble produced no speech events and no commit).

### Phase A — controlled baseline (`evals/input-gate.eval.ts`, real Realtime over WebSocket, real `VoiceSessionController`/executor, identical fixtures, 2 repetitions; text output, so read-backs/confirmations cannot occur in this harness)
Noise fixtures (10): silence, room noise, 3 babble variants (near/far), background conversation, background "Yeah, that's right", background TV "My name is Johnson…", "Um…", three noises in a row. Intentional (6, + 3 added later): "Let's start", name, name over babble, "Yes, that's correct", "No, that's not right", babble then name, and "Let's start" followed by background speech.

| Config | Noise runs answered (phantom) | Noise commits | Missed intentional | Correct names | Wrong name proposals | Commit → response (median) |
|---|---|---|---|---|---|---|
| T002 (mini, no prompt, VAD 0.5/500, VAD drives responses) | 16/20 | 34 | 0/12 | 6/6 | 5 ("Mama", "Johnson") | 6 ms |
| T002.1 (full + prompt, VAD 0.5/500) | 16/20 | 34 | 0/12 | 6/6 | 5 | 6 ms |
| VAD 0.75/700/300 + far_field, no gate | 16/20 | 20 | 0/12 | 6/6 | 0 | 8 ms |
| **T002.2** gate + VAD 0.75/700/300 + far_field | 9/20 → **8/20** after babble-rule fix | 20 | 0/12 | 6/6 | 1 ("Johnson", TV before any user speech) | 912 ms |
| T002.2 + near_field | 8/20 | 20 | 0/12 | 6/6 | 1 | 916 ms |
| T002.2 + noise reduction off | 8/20 | 20 | 0/12 | 6/6 | 2 | 884 ms |
| T002.2 without transcription prompt | 9/20 | 20 | 0/12 | 6/6 | 1 | 784 ms |

Second run with the distance heuristic (T002.1 vs T002.2, 38 runs each): background speech **after** the user had spoken was answered 6/6 (T002.1) vs **0/6** (T002.2, all `distant_voice`); phantom 16/20 vs 8/20; wrong name proposals 4 vs 2; missed intentional 0/18 both.

Conclusions:
- **No evidence of a TASK-002.1 model regression**: T002 and T002.1 behave the same on identical audio; both answer babble and both proposed "Mama"/"Johnson". Background speech is the cause, as suspected.
- Higher VAD threshold + longer silence merges segments (34 → 20 commits) but does not stop phantom turns.
- Noise reduction (near/far/off) showed **no measurable difference** on this synthetic WebSocket path (8–9/20). Kept far_field default; needs real-mic comparison (HUMAN_TESTING H17).
- The transcription prompt did not cause the babble hallucinations here (no-prompt config equal; it produced one wrong-script output). Kept.
- Remaining phantom turns are all **clear background speech before the user has spoken** (no loudness reference yet): conversation, "yeah, that's right", TV. See limitations.

### Phase B — preprocessing (configurable, env)
`VOICE_NOISE_REDUCTION` near_field | far_field (default) | off; `VOICE_VAD_THRESHOLD` 0.75, `VOICE_VAD_SILENCE_MS` 700, `VOICE_VAD_PREFIX_MS` 300 (defaults per brief). Browser AGC is a UI checkbox (echo cancellation and noise suppression always requested); the Technical panel shows what the browser actually applied (`getSettings()`). The automated fake mic is a WebAudio track and reports no EC/NS/AGC (shown as "not reported"), so **AGC on/off could not be compared automatically**: human scenario H18.

### Phase C — input acceptance gate (`src/core/voice/input-gate.ts`, controller)
- Gate on (default, `VOICE_INPUT_GATE=on`): VAD never creates or interrupts a response. Each speech segment is a candidate correlated by provider `item_id` (speech_started → committed → transcript → decision → response/tool timeline, metadata only).
- Deterministic decision, no model call. Reject: transcript failed/missing (3 s wait), empty, wrong script, filler-only ("um"), **babble-only** ("Mama, Mama, Baba" — confidently transcribed, token confidence did not catch it), low confidence (mean token prob < 0.5, or a weak token in ≤ 3 words), and **distant voice** (browser-measured segment level > 12 dB below the loudest of the user's recent accepted turns). "Mm-hmm"/"uh-huh" are replies, not fillers.
- Rejected: no response, and the item is removed from model context (`conversation.item.delete`). Accepted: exactly one `response.create`, only when no segment is undecided and no response is generating (split answers get one reply; duplicate creation prevented). A transcript arriving after the wait cannot accept the turn (decided once).
- Staleness now ignores rejected noise: a tool call is fenced only by newer speech that was accepted (or is still undecided after a bounded wait).
- Controlled barge-in (`VOICE_BARGE_IN`): `immediate` (default) cuts the assistant off at speech start via sideband cancel + clear; if that segment is then rejected, the assistant repeats its last question once (system note). `after_accept` keeps talking through noise and cuts off only an accepted turn (higher latency; unit-tested, not live-measured).
- Shown in the UI: ignored audio captions ("Ignored audio · not answered, removed from the assistant's context (reason)"), accepted/ignored counts, levels, and a push-to-talk hint after 3 ignored segments in a row.
- Distance heuristic: browser `InputLevelMonitor` (WebAudio, one number per VAD segment, `POST /voice/sessions/:id/input-level`; no audio leaves the browser by this path). Hands-free only; `VOICE_LEVEL_GATE_DB=0` disables it.

### Phase D — grounded mutations (`src/core/harness/proposal-evidence.ts`)
- `propose_answers` now requires server-derived evidence: each value must appear as a word (or spelled letters, "M, A, R, I, A" / "M-A-R-I-A") in the user's latest accepted voice turns (last 2) or the user's own typed Studio message. Otherwise `PROPOSAL_NOT_SUPPORTED` (transcript disagrees with the model's audio interpretation → ask to say/spell) or `PROPOSAL_EVIDENCE_UNCERTAIN`. No mutation in either case.
- "Let's start" cannot support "Scott" (unit + live: no proposal in 4/4 browser runs). Rejected noise is never evidence for proposals or confirmations.
- Instructions: never infer or guess a name; on these codes ask the user to say or spell it. On-screen Confirm remains the fallback.

### Phase E — push-to-talk (`mode: push_to_talk` per session)
- Mode chosen before Start (hands-free / push-to-talk). `turn_detection: null`; the mic track is disabled except while the button is held (pointer or Space/Enter).
- Press: `POST …/ptt {action:"start"}` → server cuts the assistant off (deliberate barge-in) and clears the input buffer, then the browser enables the track. Release: 250 ms tail, track disabled, `stop` → server commits; the gate decides on the transcript (confidence/babble/level rules do not apply to deliberate input; empty/filler/wrong script still rejected). Empty commit errors are handled.
- Live finding fixed: a 60 ms tap committed ~375 ms of near-silence, the transcriber produced words and the assistant answered. Now a release < 450 ms after the press (server receipt) clears the buffer instead of committing (`too_short`).

### Phase F — tests and live results
Unit/integration (`npm test`): **212 passed** (was 144). New: `tests/input-gate.test.ts` (gate rules incl. silence, babble, filler, script, low confidence, short yes/no, distance, push-to-talk; grounding incl. Let's start→Scott, spelled names, substrings), gated controller tests (noise-only, consecutive noise, valid speech after noise, split answers, delayed transcript, duplicate response prevention, unsupported/background names, background affirmative never confirms, rejected noise does not fence, accepted speech does, immediate/after_accept barge-in, resume, push-to-talk press/release/tap/empty), manager tests (modes, session config, ptt routing, snapshot without transcript text).

Browser smoke (real Chrome + WebRTC + Realtime, fake mic with synthetic clips; run against the owner's already-running dev servers, hot-reloaded; not restarted by the implementer):

| Scenario | Runs | Result |
|---|---|---|
| main (name, barge-in, re-ask, yes) | 1 | passed (all steps incl. new "proposal grounded") |
| negative ("No, that's not right" + on-screen Confirm) | 1 | passed |
| greeting-bargein | 1 | passed |
| noise-bargein (babble during greeting → cut off, rejected `babble`, item deleted, assistant resumes once, no turn answered) | 2 | passed |
| letsstart ("Let's start" answered, no name proposed; then Maria confirmed) | 2 | passed |
| noise (3 unintelligible sounds ignored; "Let's start"; 3 quieter background speech clips) | 2 | 1 passed (all 4 background segments `distant_voice`; user −13…−18 dBFS vs background −30…−36). 1 failed: **"Let's start" not detected by VAD at all** after ~30 s of babble/noise; the first background clip then became the level reference and later background speech was answered (proposal "Johnson", later corrected by the user, confirmed "Maria"). |
| ptt (unheld babble never committed; press barge-in; tap; yes) | 2 | 1 failed (tap answered → fixed with minimum hold), then passed |

Measurements (this task's smoke runs; synthetic speech; small samples):
- Browser: speech_stopped → first audible reply: **median 1789 ms** (n=26, 1359–2712). TASK-002.1: 1026 ms. The gate waits for the transcript (~0.45–1.1 s) before `response.create`; speech_stopped itself now comes 700 ms (was 500 ms) after the end of speech.
- Browser: barge-in → assistant silent: **median 99 ms** (n=7: 70, 78, 84, 99, 111, 180, 363 [push-to-talk press]). TASK-002.1: 281 ms. Small sample; measured from the speech_started receipt/press in the browser.
- Backend: speech_stopped → model audio started: median 1622 ms (n=22).
- Rejected turns, false activations, missed speech, wrong proposals: see tables above. Incorrect confirmations: **0** in all live runs; no confirmation from background speech observed.

### Changed files
- New: `src/core/voice/input-gate.ts`, `src/core/harness/proposal-evidence.ts`, `src/components/voice/input-level-monitor.ts`, `evals/input-gate.eval.ts`, `vitest.eval.config.ts`, `scripts/eval/realtime-probe.mjs`, `scripts/smoke/generate-noise-clips.mjs`, `tests/input-gate.test.ts`.
- Changed: voice controller (candidates, gate, owed responses, barge-in, push-to-talk, levels), session manager (modes, ptt, input-level, snapshot), session config (gate, noise reduction, VAD tuning, PTT), voice turn tracker (rejected speech), operations/errors/instructions (grounding), Studio tools (grounded proposals), env + `.env.example`, routes, UI (mode selector, hold-to-talk, AGC checkbox, mic settings, ignored captions, hint), quality (mean token prob), smoke script (4 new scenarios), tests.

### Commands and results
- `npm run lint` exit 0 · `npm run typecheck` exit 0 · `npm test` 212/212.
- `node --env-file=.env scripts/run-vitest.mjs run --config vitest.eval.config.ts` (live eval; env `EVAL_REPS`, `EVAL_CONFIGS`, `EVAL_FIXTURES`) — results above; report `.smoke/input-gate-eval.json` (git-ignored, synthetic transcripts only).

### Known limitations (background-speaker isolation)
- **The system cannot identify who is speaking.** Transcript confidence is not speaker identity. A clear voice from a TV or another adult is, to the gate, the same as the applicant.
- The distance heuristic only works **after the applicant has spoken** (it needs a reference) and only when the other voice is clearly quieter (> 12 dB in the browser measurement). A loud nearby second speaker, or the applicant speaking softly, defeats it; browser AGC reduces level differences; a background voice heard before the applicant speaks becomes the reference.
- Consequence: before the applicant speaks, background speech can be answered, and a background name can be **proposed** (grounding passes because the words were really said). Confirmation still needs a delivered read-back and a clear "yes" from an accepted turn afterwards; a background "yes" at a similar level would pass. Not observed, but possible. **Push-to-talk is the mitigation for noisy rooms** (unheld audio is never committed).
- Babble detection is a word list for the reported scenario (mama/baba/dada…), not general babble recognition.
- One missed intentional utterance in live runs ("Let's start" after prolonged babble/noise, 1 of 4 plays); cause not established (VAD threshold 0.75 + far_field after noise exposure is a hypothesis, untested).
- Latency regression (~+0.75 s to first audio) is the cost of judging the transcript before replying.
- Noise-reduction modes and AGC not compared on a real microphone; network recovery (H14) still untested.

### Review status
Committed locally for independent review; not pushed. Stop before TASK-003.
