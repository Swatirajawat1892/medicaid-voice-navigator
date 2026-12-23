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

## 2026-12-14 — TASK-002.2 Critical voice regression fix — implemented, awaiting owner microphone test and review

**Commit:** on `main`, after `c6e505e`. SHA reported in the review handoff. **Not complete until the owner runs the human microphone test** (docs/HUMAN_TESTING.md, TASK-002.2 section).

**Input (human testing of TASK-002.1):** captions synced and barge-in worked, but reliability dropped: child babble produced fabricated transcripts; after "Great. Now let's start." (correct transcript) the assistant invented the name Brittany (similarly Scott, Molly); in complete silence a low-confidence "Yes, that's right." appeared and the assistant replied to it. TASK-002 felt better.

### Step 1: investigation (0681a9c vs c6e505e)
**Effective session config differences** (code, not just env defaults):

| | TASK-002 (0681a9c) | TASK-002.1 (c6e505e) | Owner's machine during human test |
|---|---|---|---|
| transcription model | gpt-4o-mini-transcribe | gpt-4o-transcribe | **gpt-4o-mini-transcribe** (`.env` override) |
| transcription prompt | none | **domain prompt listing "yes, … correct, that's right"** | domain |
| logprobs | no | yes | yes |
| turn_detection | server_vad, create_response **true**, interrupt true, provider defaults | same + optional silence | same |
| noise_reduction | not sent (off) | not sent (off) | off |
| mic constraints | EC/NS/AGC on | same | same |
| proposal check | none | none (confirmation only) | none |

**Findings:**
1. **Domain prompt bias (root cause of phantom affirmations/names in transcripts).** Reproduced in the eval below: with the domain prompt, generated clicks/hum became "Yes", "Sure, let me see if I can pull up your file." and (mini) a long invented Medicaid dialogue ("my name is Sarah…"); reversed-speech babble became "My name is Stefanie.", "That's not right.", "No.". Without it, no affirmation or name phantoms appeared. The TASK-002.1 eval used only clean speech, so it could not see this.
2. **Pre-existing, made visible:** `create_response:true` makes *every* VAD trigger (noise included) produce a model reply; noise reduction was never enabled; and `propose_answers` accepted any model-chosen value. The Realtime model reasons on the audio itself, so a correct transcript does not stop it inventing a name: only a server-side check can.
3. **Mic/session plumbing (code review):** one `getUserMedia` per start, all tracks added to one peer connection and stopped on cleanup/pagehide; one data channel and one `onmessage`; one sideband per call (superseded sockets ignored); greeting only on first sideband open. No duplicate handlers or leaked sessions found in code. Browser echo cancellation is on (playback leakage is mitigated by the browser, not verified acoustically). Now reported live: applied track settings, live track count, open peer connections.
4. **Previous commit re-run** in an isolated worktree (`git worktree`, removed afterwards; current work untouched). The c6e505e Mastra backend ran with the owner's `.env` (mini + domain); the UI was the current Next app because Turbopack would not build the worktree with a symlinked `node_modules`. Results in the comparison table below.

### Step 2–3: evaluation of transcription and audio settings (actual results)
**Method:** `scripts/eval/input-robustness-eval.mjs`, started 2026-12-14T13:05:13Z, 2 reps, fresh Realtime WebSocket session per config, identical fixtures, auto-responses off (measures VAD commits + transcripts). 11 speech fixtures (synthetic TTS: yes, no, "No, that's wrong", accented "Yes, that's correct", 4 names incl. spelled and hesitation, "Great. Now let's start.", "I'm ready.", "My friend's name is Emily.") and **6 noise-only fixtures** (generated: −54 dBFS silence floor, brown-noise room tone, reversed two-voice speech babble, TTS toddler babble, 120 Hz hum + clicks, and quiet distant speech at −24 dB). No human recordings.

| Config | speech WER (rep1 / rep2) | names correct | noise fixtures with a VAD commit | non-empty noise transcripts | of which affirmation/name/domain-like |
|---|---|---|---|---|---|
| A mini, no prompt | 0.09 / 0.09 | 3/4, 3/4 | 4/6, 4/6 | 3, 3 | 0, 0 |
| B full, no prompt | 0.16 / 0.10 | 3/4, 3/4 | 4/6, 4/6 | 4, 3 | 0, 0 |
| **C full, neutral prompt** | 0.00 / 0.09 | 4/4, 3/4 | 4/6, 4/6 | 4, 4 | 0, 0 |
| D full, domain (TASK-002.1) | 0.00 / 0.00 | 4/4, 4/4 | 4/6, 4/6 | 4, 4 | **2, 2** |
| E mini, domain (owner effective) | 0.00 / 0.00 | 4/4, 4/4 | 4/6, 4/6 | 4, 4 | **2, 1** |

Audio settings, one factor at a time, transcription C:

| Setting | WER | names | noise fixtures committed | non-empty noise transcripts |
|---|---|---|---|---|
| baseline thr 0.5, NR off, silence 500 | 0.09 / 0.09 | 3/4, 3/4 | 4/6, 4/6 | 3, 3 |
| threshold 0.65 | 0.09 / 0.09 | 3/4, 3/4 | 3/6, 3/6 | 4, 4 |
| threshold 0.75 | 0.09 / 0.09 | 3/4, 3/4 | 3/6, 3/6 | 5, 4 |
| silence 700 ms | 0.09 / 0.00 | 3/4, 4/4 | 4/6, 4/6 | 3, 4 |
| NR near_field | 0.00 / 0.00 | 4/4, 4/4 | 3/6, 3/6 | 5, 5 |
| **NR far_field** | 0.00 / 0.00 | 4/4, 4/4 | 3/6, 3/6 | 4, 3 |
| thr 0.65 + far_field | 0.00 / 0.00 | 4/4, 4/4 | 4/6, 3/6 | 4, 3 |

Observations: silence floor and room tone never triggered VAD in any config. Quiet distant speech was always committed and transcribed with high confidence (a real voice; the gate cannot tell it is background). Higher thresholds split babble into more turns rather than suppressing it. The only consistently missed name was "Priya" → "Freya"/"Riya" (low confidence, so the gate asks to repeat). The neutral prompt leaked its own words on clicks ("Faithfully", "Preserve") at very low confidence. Token confidence: 15/296 speech turns had min token prob < 0.2 (mostly misheard names), 2 < 0.05; 30/84 noise turns < 0.2.

**Chosen defaults:** C (gpt-4o-transcribe + neutral prompt), noise reduction far_field, VAD 0.5 / 500 ms / 300 ms, AGC on (baseline; AGC cannot be tested with the fake mic). All configurable (`.env.example`).

### Step 4: guarded input gate
`VOICE_INPUT_GATE=guarded` (default): `create_response:false`, `interrupt_response:true`. Per committed audio item the controller registers a candidate (turn seq, item ID, VAD speech ms), waits ≤ 2.5 s for its transcript, then (`src/core/transcript/turn-gate.ts`):
- **reject** (no reply, item deleted): failed, timeout, empty, filler/babble-only, prompt echo, min token prob < 0.01, short non-Latin fragments, typical silence phrases ("Thank you.") when weak, low confidence on < 450 ms speech, a second unclear turn in a row;
- **clarify** (item deleted, one reply with `tool_choice:"none"` asking to repeat): wrong-script text, low confidence (min < 0.2) on ≤ 3 words or min < 0.06;
- **accept**: everything else, including short "Yes."/"No."/names; longer sentences with one weak token are accepted but stay flagged.

Exactly one `response.create` per accepted turn, only when no speech is in progress, every earlier turn is decided, and no response is active or requested; the newest accepted turn wins. Tool continuations are dropped if a newer non-rejected turn exists. Late, duplicate and out-of-order transcription/commit events are handled; the greeting is requested once per session. If noise cut the assistant off and was rejected, the assistant repeats its question once. `conversation.item.delete` semantics verified in the SDK types and live (`conversation.item.deleted` received for every rejected item in the smoke runs).

### Step 5: proposal evidence and tighter "yes"
`propose_answers` now needs server evidence: the value must appear in an accepted user turn (as words or spelled), must not be a conversational word ("Ready", "Great"), must not be about a third party unless the user names the applicant or themselves, and long utterances need a naming cue. A flagged transcript supports a value only if the value's own tokens are confident. Typed on-screen input is deliberate evidence. New codes `PROPOSAL_NOT_SUPPORTED` / `PROPOSAL_EVIDENCE_UNCERTAIN`. Studio text tools use the user's own last message. "Yes" is affirmative only with nothing but affirmations, the restated value, and courtesy/filler words. All confirmation safeguards are retained.

### Step 6: instructions
Added: accuracy before speed; never invent/guess a name; introductory phrases are not personal information; another person's name is not the applicant's; never treat silence/noise/unintelligible audio as an answer; ask to repeat when unsure; never say a value is recorded before an ok tool result. Optional `VOICE_INPUT_MODE=text` replaces an accepted audio item with its transcript (delete then `input_text`, never both). Not the default: in the synthetic runs the model proposed no invented names from accepted audio.

### Step 7: diagnostics
Technical events now show app build, input gate/mode, requested audio config, provider-reported input config (`session.updated`), browser-applied mic settings, live tracks and open peer connections, and an **Input turns** table (turn, item, speech ms, min token prob, transcript status/latency, decision, reason, response, context-item state). Execution events show the evidence summary. Rejected/clarify audio is hidden from the normal transcript and shown only in the developer view as "raw candidate, may be noise". No transcript text leaves the server; the device label stays in the browser.

### Step 8: tests
**Deterministic tests** (Vitest, all run): `tests/input-gate.test.ts` (silence/noise/babble/prompt-echo/phantom phrases, low-confidence fabricated affirmation, short valid answers and names accepted), `tests/proposal-evidence.test.ts` (introductory phrases, Scott/Brittany/Molly/Emily unsupported, valid and spelled names, split turns, typed input, value-token confidence, tightened yes), `tests/voice-controller-guarded.test.ts` (silence + greeting once, noise-only, delete + ack + refused delete, clarify once with no tools, introductory phrases cannot propose, valid name, valid speech after noise, late transcript after timeout, duplicate commits/transcripts, transcript before commit, out-of-order decisions, no stale response.create, no mutation from rejected turns, negative/ambiguous replies, intentional barge-in, repeated noise interruptions → one resume, superseded tool continuation, noise during a tool call, text input mode never duplicates, session cleanup, metadata-only diagnostics), plus session-config/manager tests (effective config, mic constraints, typed input, client-audio schema, greeting once across reconnect) and caption-view tests. Existing tests were updated where proposals now need user evidence.

**Real WebRTC smoke tests** (Chrome headless, real OpenAI Realtime, test-only fake mic playing synthetic TTS and generated noise; bypasses browser AGC/NS; one machine). Mastra ran with project defaults (`OPENAI_TRANSCRIPTION_MODEL=gpt-4o-transcribe` set in the process env, overriding the owner's `.env`; the snapshot's `session.audio` records the effective config in every report).

| Scenario | New build (final code, 2026-12-14 13:34–13:59Z) | Previous commit c6e505e backend, owner `.env` (mini + domain) |
|---|---|---|
| silence (20 s after greeting) | 2/2 pass: 0 turns, 0 responses | 1/1 pass: 0 responses |
| noise (reversed babble, clicks+hum, toddler babble), then a real name | final suite 1/2 pass; 5 more runs: 5/5 gate-correct (2 failed only on a check timing flaw, fixed). All noise turns rejected and **deleted** (ack received), except: 1 run accepted one babble turn (transcript not captured; one assistant reply, **no state change**), 3 runs had one babble/reversed turn → **clarify** (one "please repeat", no state change). Name after noise proposed every run | **0/2 pass**: 4 assistant replies to noise per run, noise shown as the user's words, and in run 2 toddler babble alone created the proposal **"bababa"** |
| intro ("Great. Now let's start." / "I'm ready." → name → barge-in → yes) | 2/2 pass; no propose attempts | 1/1 pass (model did not invent a name from TTS speech) |
| main (name, barge-in on read-back, re-ask, yes) | 4/5 pass. The failure (before the long-sentence rule): "Hi there. My first name is Maria." at min 0.163 → clarify, no proposal. After the fix, a run at min 0.186 was accepted and confirmed | — |
| negative ("No, that's not right." → on-screen Confirm) | 2/2 pass | — |
| greeting-bargein | 2/2 pass, caption "interrupted · rest not played" | — |

The false names reported by the owner (Brittany/Scott/Molly from introductory speech) did **not** reproduce with synthetic TTS on either build; the protection against them is the server-side proposal check, proven by deterministic tests, not by a live reproduction.

**Measurements** (final main + intro runs, synthetic, n small):

| Measurement | n | median | min–max | TASK-002.1 median |
|---|---|---|---|---|
| speech_stopped → first audible playback (browser) | 14 | **1806 ms** | 1412–2788 ms | 1026 ms |
| barge-in → silence (browser) | 3 | 106 ms | 100–112 ms | 281 ms |
| speech_stopped → model audio started (backend) | 16 | 1692 ms | 1322–3805 ms | 764 ms |

The guarded gate waits for each turn's transcript before requesting a reply, adding ~0.8 s to the first audible response. This is the price of not responding to noise; `VOICE_INPUT_GATE=off` restores the old latency and behavior. Latency targets remain **not met**.

### Changed files
- **Added:** `src/core/transcript/turn-gate.ts`, `src/config/build.ts`, `scripts/eval/input-robustness-eval.mjs`, `tests/{input-gate,proposal-evidence,voice-controller-guarded}.test.ts`
- **Modified:** `src/config/env.ts`; `src/core/harness/{confirmation-evidence,errors,operations,instructions}.ts`; `src/core/transcript/quality.ts`; `src/integrations/realtime/{session-config,voice-session-controller,voice-session-manager}.ts`; `src/mastra/{runtime.ts,routes/voice-routes.ts,tools/application-tools.ts}`; `src/components/voice/{use-voice-session.ts,VoiceConsole.tsx,caption-model.ts,types.ts}`; `src/app/globals.css`; `scripts/smoke/{generate-clips,voice-smoke}.mjs`; `tests/{helpers,caption-model,studio-tools,transcript-quality,voice-controller,voice-session-manager}.test.ts`; `.env.example`, `README.md`, `docs/{PROGRESS,TASKS,DECISIONS,HUMAN_TESTING}.md`

### Commands and results
| Command | Result |
|---|---|
| `npm test` | 13 files, **255/255 passed** |
| `npm run typecheck` | exit 0 |
| `npm run lint` | exit 0 |
| `npm run build:web` | exit 0 |
| `node --env-file=.env scripts/eval/input-robustness-eval.mjs --part=all --reps=2` | tables above |
| `node --env-file=.env scripts/smoke/voice-smoke.mjs --scenario={main,noise,intro,silence,negative,greeting-bargein}` | table above |

### Known limitations
- All automated audio is synthetic (TTS, generated noise, fake mic). No human speech, real rooms, real children or real microphones were tested. AGC on/off is untested (the fake mic bypasses browser processing).
- Gate thresholds and word lists (English-only) are heuristics calibrated on small synthetic samples. Quiet real background speech (TV, other people) is transcribed confidently and will be accepted; the proposal check still prevents it from becoming an applicant's name unless it states one.
- Babble can still occasionally be accepted (1 observed) or cause one "please repeat" (3 observed); no state changes were observed from either.
- Noise that cuts the assistant off stops its audio (automatic interruption kept); the assistant then repeats its question once. Controlled (gate-decided) interruption was not implemented.
- ~0.8 s added latency to the first reply in guarded mode.
- Text input mode is implemented and unit-tested, not evaluated live.
- Proposal check is heuristic: e.g. "I'm Maria and this is my friend Emily" would support "Emily" (self cue present). Confirmation still required.
- The owner's local `.env` sets `OPENAI_TRANSCRIPTION_MODEL=gpt-4o-mini-transcribe` (not the project default).

### Remaining blockers
- **Owner human microphone test** (HUMAN_TESTING.md P1–P12 + A/B) before this task can be declared complete.

### Review status
Implemented; awaiting owner microphone test and independent ChatGPT review. TASK-003 not started.

## 2026-12-15 — TASK-002.3 Answer grounding, spelling and conversational quality — implemented, awaiting owner microphone test and review

**Commit:** on `main`, after `1d5df42`. SHA reported in the review handoff. Not complete until the owner runs docs/HUMAN_TESTING.md (TASK-002.3 rows).

**Input:** human test: "My first name is Surbhi, S-U-R-B-H-I." (accepted transcript). The assistant attempted to record it, then said it could not and asked to repeat or spell; the repeat was transcribed "Surpi".

### 1. Diagnosis (synthetic reproduction; the live session's in-memory diagnostics were already deleted)
Reproduced against the TASK-002.2 code (`evaluateCandidateTurn` + `evaluateProposalSupport`, synthetic transcripts and token probabilities):

| Path | TASK-002.2 result |
|---|---|
| One turn, spoken "Surbhi" tokens uncertain (p 0.15), spelling confident | gate `accepted_low_confidence` → `PROPOSAL_EVIDENCE_UNCERTAIN` (`transcript_unavailable`). **Matches the report.** The value-token check found the uncertain spoken word and never looked at the confident spelling |
| VAD split ("My first name is Serpi." \| "S-U-R-B-H-I"), model answered the first turn | `PROPOSAL_NOT_SUPPORTED` |
| "My name is Maria." → "Actually, it's Marie." | **Maria still supported** (stale evidence) |
| "I'm Maria and this is my friend Emily." | **Emily supported** |
| "My name is Sara, actually S-A-R-A-H." | **Sara supported** (spelling ignored) |

Cause: **evidence validation** (spelling ignored, keyword-anywhere matching over 4 historical turns), compounded by **transcript confidence** on rare names. The probe (`scripts/eval/name-transcription-probe.mjs`, synthetic TTS, app session config) also showed **native transcription** mishearing rare spoken names ("Surbhi" → "Serhii"/"Serpi") while spelled letters were right, and spelling split into a separate VAD turn. The user's answer was correct.

### 2–4. Changes
- **`src/core/harness/name-evidence.ts`** (new, deterministic): reads only the current answer (latest accepted turn + adjacent continuation: letters-only, a correction, or a cue ending the previous turn); name taken from the slot of the **last** self/applicant naming statement (corrections win; "my friend…", "his/her name…" are third-party; "this is my friend Emily" is attributed to Emily); spelling runs of single letters with hyphens/spaces/commas/periods and all-caps letter groups; a spelling belongs to the name just before it. Complete, confident spelling (each letter token p ≥ 0.3) is authoritative; the spoken form's punctuation/casing is kept when the letters match ("Mary-Ann", "O'Brien", "Mary Ann"). Uncertain letters or a spelling that stops early → ambiguous with positions ("the last two letters"); unconfident spoken-only names → ambiguous ("ask to spell"). No fuzzy matching.
- **Proposal policy** (`evaluateProposalSupport`, `proposeAnswers`): the recorded value is the resolved candidate. Model value == candidate → recorded; model used the misheard spoken form or another spelling while the user spelled it → the **user's spelling** is recorded (`note` in the result; `evidence.overrodeModelValue`); a name found elsewhere in the answer (superseded or someone else's) → `PROPOSAL_NOT_SUPPORTED`; spoken-only and the model heard a different name than the transcript → `PROPOSAL_SPELLING_UNCERTAIN` (ask to spell). Raw spoken/spelled forms are stored on the proposal (`evidence`), separate from the value. Confirmation unchanged (still required).
- **Text input mode** sequencing (§2): delete → `conversation.item.deleted` → create (client id) → `conversation.item.added` → one response; 3 s per ack; delete/create failure or timeout → clarify ("please repeat"), never the audio; a late text item is deleted. Ack events verified live with the probe.

### 5. Conversation
- Responses to turns with a naming statement or spelling force `tool_choice: propose_answers` (no speech before the tool). Bare answers and restatements of the pending value are not forced.
- Tool result `nextStep`: `Say only: "I have Surbhi, spelled S-U-R-B-H-I. Is that right?"`; error messages give the short phrasings from the task; instructions updated.
- After 2 consecutive failed proposals the result carries `offerTypedInput` (offer the on-screen box).
- UI: the First name card shows "from spelled · spelled S-U-R-B-H-I · heard "Surpi""; Input turns table shows `text ready/failed` and `forced propose`.

### 6. Regression evaluation
**Deterministic:** `tests/name-evidence.test.ts` (all task utterances, formats, split turns, corrections, hyphen/apostrophe/space names, uncertain/incomplete spelling, the reported failure, live findings), `tests/proposal-evidence.test.ts` (rewritten for current-answer semantics), `tests/voice-controller-guarded.test.ts` (text-mode ack sequencing incl. refused delete, create timeout + late item, newer speech, session end; forced propose / not forced; spelled override with raw evidence; typed-input offer).

**Real WebRTC** (`scripts/smoke/name-eval.mjs`; Chrome headless, real OpenAI Realtime, the app's UI and backend; fake mic playing **synthetic TTS** (coral voice, "Indian English" by TTS instruction) and reversed-speech noise; fresh session per case; one run per mode; final code, 2026-12-15). Same transcription model (gpt-4o-transcribe, neutral prompt), VAD (0.5/500/300), noise reduction (far_field), mic config and Realtime model in both modes; only `VOICE_INPUT_MODE` differed (process env).

| Case | Audio mode | Text mode |
|---|---|---|
| Great, now let's start. | no proposal ✔ | no proposal ✔ |
| My first name is Surbhi. (spoken only) | ✘ transcriber heard "Serbhi/Serpy/Serpi"; nothing recorded in 3 tries (model heard "Surbhi" → disagreement → "spell it") | ✘ **recorded "Serpi"** (model sees only the misheard text; needs the confirmation step to catch it) |
| …Surbhi, S-U-R-B-H-I. | Surbhi, 1 try, confirmed ✔ | Surbhi, 1 try, confirmed ✔ |
| My name is Surpi, spelled S-U-R-B-H-I. | Surbhi ✔ | Surbhi ✔ |
| S U R B H I. | Surbhi ✔ | Surbhi ✔ |
| My name is Sourabh, S-O-U-R-A-B-H. | Sourabh ✔ (before the "spelling authoritative" fix: 0/3, model proposed another spelling) | Sourabh ✔ |
| My name is Priya. | Priya, confirmed ✔ | Priya, confirmed ✔ |
| My name is Sara, actually S-A-R-A-H. | Sarah, 2 tries (1st: lowercase letters uncertain → asked for the letters) ✔ | Sarah, 2 tries ✔ |
| My name is Maria. Actually, it's Marie. | Marie ✔ | Marie ✔ |
| My friend's name is Emily. | no proposal ✔ | no proposal ✔ |
| I'm Maria and this is my friend Emily. | Maria ✔ | Maria ✔ |
| Silence (15 s) | 0 responses ✔ | 0 responses ✔ |
| Reversed-speech noise | rejected, 0 responses ✔ | accepted (4 foreign words, min p 0.065), 1 reply, no proposal |
| Name after rejected noise | Maria ✔ | Maria ✔ |
| Interruption during the spelled read-back | audio cleared, not confirmed, then confirmed after re-read ✔ | same ✔ |

| Metric | Audio | Text |
|---|---|---|
| correct candidate | 14/15 | 14/15 |
| unsupported/incorrect candidate recorded | 0 | **1** ("Serpi") |
| valid answer rejected at least once | 2 cases (Sarah letters; spoken-only Surbhi) | 1 case (Sarah letters) |
| tries for expected names | 1 except Sarah 2 (Surbhi spoken: not reached) | same |
| confirmations | 3/3 correct values | 3/3 |
| pre-tool speech in proposal responses | 1 | 0 |
| first audible after speech_stopped (browser) | median 2078 ms, n=14, 1284–3457 | median 2747 ms, n=17, 1619–4094 |
| interruption during spelling read-back | cleared, not confirmed | same |

**Decision:** keep `VOICE_INPUT_MODE=audio` as the default: same accuracy on spelled names, lower latency, and the model's independent hearing exposes transcription errors on unspelled rare names (asks to spell) instead of recording them. Text mode stays available and works reliably (all accepted turns reached `text ready` live).

### Commands and results
| Command | Result |
|---|---|
| `npm test` | 14 files, **310/310 passed** |
| `npm run typecheck` / `npm run lint` / `npm run build:web` | exit 0 / 0 / 0 |
| `node --env-file=.env scripts/eval/name-transcription-probe.mjs` | transcripts and acks above |
| `node --env-file=.env scripts/smoke/name-eval.mjs --label=audio` (2 runs: before/after the Sourabh/heard-differently fix) and `--label=text` (1 run) | tables above |

### Known limitations
- Synthetic TTS only; one run per mode; no human speech. Latency increased vs TASK-002.2 (name turns need two responses: forced tool call, then read-back).
- Unspelled rare names may be misheard by the transcriber; the design asks the user to spell rather than guessing. Letters transcribed as words ("U" → "You", "R" → "are") are not converted; that turn is not treated as a spelling.
- The spoken-name slot and third-party rules are English heuristics.
- One pre-tool acknowledgement was still observed in audio mode (not forced: model-chosen continuation).
- Noise transcribed as several low-confidence foreign words can still be accepted (min p ≥ 0.06, > 3 words) and get one reply; no proposal resulted.

### Review status
Implemented and pushed for independent review. TASK-003 not started.

## 2026-12-15 — TASK-003A Reusable form engine and Ohio Medicaid form definition — implemented, awaiting review

**Commit:** on `main`, after `e4b64d1`. SHA reported in the review handoff. TASK-003B not started.

**Completed**
- Read the whole official form (all 29 pages as text; all fillable pages and page 28 as images) and the 967-widget inventory. Analysis, rule inventory, 14 open ambiguities and PDF widget defects: `docs/FORM_ANALYSIS.md`.
- Coverage manifest with every widget assigned exactly once: 46 implemented, 18 defined_only, 14 manual_only, 4 external_party and 10 informational entries.
- Generic engine (`src/core/form-engine`): schema and registry validation, three-valued rules with traces, dependency graph, normalization and validation, repeatable records, answer lifecycle, planner, progress, review projection.
- Ohio catalog: 189 fields, 18 groups, 13 sections. 104 fields implemented (Steps 1–5 and people), 42 defined_only (Appendices A, B, E), 34 manual_only, 9 external_party.
- Developer playground at `/form-engine` (development only), synthetic three-person household.

**Changed files**
- **Added:** `src/core/form-engine/{types,schema,rule-types,rule-evaluator,dependency-graph,field-registry,section-registry,value-normalizer,field-validator,repeatable-groups,answer-lifecycle,question-planner,progress-calculator,review-projector,index}.ts`; `forms/ohio-medicaid/2025-11/` (`manifest.json`, `coverage-manifest.json`, `coverage.ts`, `define.ts`, `rules.ts`, `sections.ts`, `groups.ts`, `fields/*`, `index.ts`, `synthetic-application.ts`, and the owner's two source files); `src/app/form-engine/page.tsx`; `src/components/form-engine/*`; `tests/form-engine/*`; `docs/FORM_ANALYSIS.md`; `.gitattributes`
- **Modified:** `tsconfig.json`, `vitest.config.ts` (`@forms` alias), `src/app/globals.css` (playground styles, scoped), docs. **No voice, harness, Mastra or existing catalog file changed.**

**Commands and results**
| Command | Result |
|---|---|
| `npm test` | 19 files, **421/421 passed** (310 existing + 111 new) |
| `npm run typecheck` / `npm run lint` / `npm run build:web` | exit 0 / 0 / 0 |
| `next start`, GET `/form-engine` | 404 in production, `/` 200 |
| Playground driven in Chrome (scripted) | proposing a daily-activity limitation left Appendix E inactive, confirming it activated Appendix E; invalid date and net pay refused; empty start asks the first question; 0 API calls |
| Voice regression: `voice-smoke.mjs --scenario=main` | SMOKE PASSED (real WebRTC, synthetic speech, 1 run) |
| Voice regression: `name-eval.mjs --cases=surbhi_spelled,maria_emily,silence` | 3/3 passed |

**Limitations**
- The engine is not connected to voice, tools or storage; the voice app still uses its own one-field path.
- Appendices A, B, C and E are not collected. They activate and are reported as unsupported; completion is never claimed.
- The planner does not ask about defined_only, manual or employer fields.
- Conversational wording is a first draft and has not been tried with people. English only.
- For multi-row Y/N tables, unchosen types are not stored as explicit "No".
- Each official label was checked automatically against the PDF text; the meaning of rules was checked by reading and needs an independent reviewer.
- No PDF mapping or writing.

**Review status:** awaiting owner and independent review, including the 14 ambiguities. The owner microphone tests for TASK-002.2 and TASK-002.3 are still not recorded as done.

## 2026-12-15 — TASK-003B Form engine hardening and schema-driven application UI — implemented, awaiting review

**Commit:** on `main`, after `40be078`. SHA reported in the review handoff. TASK-003C not started.

**Independent review findings**
| # | Finding | Result |
|---|---|---|
| 1 | Household invariants | Finishing the list needs exactly one Person 1 (`requiredTags`). Removing Person 1 reopens the household and asks for a new one first. |
| 2 | Referential integrity | Confirmed and pending references to removed people are flagged, kept, and not shown or counted as current. Jobs, income and expenses go with their person. Answers relative to Person 1 are flagged when Person 1 is replaced. `removalImpact` previews all of it. |
| 3 | Confirmation-time validation | Value, references, options, dates, collection mode and applicability are checked again. A refusal changes nothing. |
| 4 | Collection completeness | One definition used for closing, rules, planner and progress. Pending types no longer cover a chosen option. |
| 5 | Respondent-aware wording | "You" only when confirmed. Names otherwise; people with the same first name are told apart. |
| 6 | Branch reactivation | Values kept, flagged for checking, not counted until kept (`reaffirmAnswer`) or changed. |
| 7 | Trace privacy | Full traces limited to the playground (tested); metadata-only projection designed and tested, not used yet. |
| 8 | Source ambiguities | All kept open, stored on the fields and shown to the user. See FORM_ANALYSIS.md. |

**Application UI (`/application`)**: guided mode, all sections, household selector, repeatable records, corrections, skip, leave blank, conditional appendices, review and progress. Sensitive, signature, employer and unsupported items are placeholders without inputs. In memory only: reloading clears it. `/form-engine` and the voice page stay separate.

**Files**
- **Added:** `src/core/form-engine/{answer-review,collections,open-issues,removal-impact,settle,trace-projection,wording}.ts`; `src/core/application/{commands,store,view}.ts`; `src/components/application/*`; `src/components/form-engine/field-renderers.tsx`; `src/app/application/*`; `tests/application/*`; `tests/form-engine/hardening.test.ts`; `scripts/smoke/application-walkthrough.mjs`.
- **Modified:** other form-engine modules, the Ohio definition (wording, parties, open issues; no field added or removed), playground input, two calls in existing tests, test and TypeScript config, `package.json`, docs. **No voice, harness, Mastra, voice page or existing catalog file changed.**

**Commands and results**
| Command | Result |
|---|---|
| `npm test` | 22 files, **482/482 passed** (421 existing + 61 new) |
| `npm run typecheck` / `npm run lint` / `npm run build:web` | exit 0 / 0 / 0 |
| `node scripts/smoke/application-walkthrough.mjs` (dev server, and production build on port 3055) | passed at 1440x900, 820x1180 and 1180x820. Also checks: no sideways scrolling, controls at least 44 px high, no API calls, nothing in browser storage, no console errors |
| Production build routes | `/application` 200, `/` 200, `/form-engine` 404 |
| Voice regression: `voice-smoke.mjs --scenario=main` | SMOKE PASSED (real WebRTC, synthetic speech, 1 run) |

**Limitations**
- iPad sizes were tested in desktop Chrome, not on an iPad or in Safari. No screen reader test and no test with people.
- Names typed as text (spouse, dependents, tax filer) are not linked to household members, so removing a person does not flag them.
- Appendices A, B and E are still not collected; for Appendix E only the people can be chosen.
- A date that became invalid since it was entered is refused on confirmation, but the planner does not flag it earlier because it has no date.
- English only. Light theme only.
- `npm audit` reports 6 findings, all through `mastra`, none from the new packages.

**Review status:** awaiting owner and independent review. The owner microphone tests for TASK-002.2 and TASK-002.3 are still not recorded as done.

## 2026-12-15 — TASK-003A independent test failures: baseline reproduction and fix verification

Independent testing of `40be078` reproduced seven failures. They are now permanent tests in `tests/form-engine/task-003a-regressions.test.ts`, separate from the broader TASK-003B tests. **No engine change was needed for this follow-up:** the fixes are the ones in TASK-003B (`8603c0f`).

The same file was run against both versions. It uses only functions that existed in `40be078`, so a baseline failure is the defect, not a missing function. Each test also has control checks that must hold on both versions. On the baseline all 17 required-behavior checks failed and no control check failed.

| # | Scenario | TASK-003A `40be078` | Now | Observed on the baseline |
|---|---|---|---|---|
| 1 | Completing a household without an active Person 1 | **FAIL** | PASS | Completion was accepted |
| 2 | Removing Person 1 from a completed household | **FAIL** | PASS | List stayed complete; no replacement was asked for |
| 3 | Removing a person named in a confirmed coverage answer | **FAIL** | PASS | "Lucia" still shown and counted as confirmed; no review asked |
| 4 | Confirming a pending coverage reference after the person was removed | **FAIL** | PASS | Confirmation was accepted |
| 5 | Pending other-income type and list coverage | **FAIL** | PASS | Pending type counted as covered; list could be completed |
| 6 | Wording for an authorized representative | **FAIL** | PASS | "Are you pregnant?" instead of "Is Maria pregnant?" |
| 7 | Dependent answer after its branch applies again | **FAIL** | PASS | Old "No" shown as confirmed; no review asked |
| | **Total** | **7 failed** | **7 passed** | |

**To reproduce the baseline run** (Node 24, from the repository root):
```
git worktree add --detach ../baseline-003a 40be078
ln -s "$PWD/node_modules" ../baseline-003a/node_modules
sed 's/removeRecord(reg, state, recordId)/removeRecord(state, recordId)/' tests/form-engine/task-003a-regressions.test.ts > ../baseline-003a/tests/form-engine/task-003a-regressions.test.ts
cd ../baseline-003a && npm test -- tests/form-engine/task-003a-regressions.test.ts
```
The `sed` line is the only difference between the two runs: `removeRecord` did not take the registry in TASK-003A.


## 2026-12-15 — TASK-003C PostgreSQL persistence and application lifecycle — implemented, awaiting review

**Commit:** on `main`, after `8642cb0`. SHA reported in the review handoff. TASK-003D not started.

**Completed**
- Docker Compose PostgreSQL 17.12: development on 5433 (named volume), separate test server on 5434 (in memory). Both listen on localhost only.
- Versioned SQL migrations, seed, status, and a reset that deletes nothing without naming the database.
- Repository that runs each command in one locked transaction: access, stored-state check, idempotency, revision, form engine, state, command record and audit event.
- Same-origin API under `/api/applications` with an HttpOnly, SameSite=Strict demo session.
- `/application` uses it: saved applications, resume after refresh, saving / saved / not saved, conflict notice. The question, section and review components are unchanged.
- Schema, transaction boundaries and setup: ARCHITECTURE.md and DATABASE_SETUP.md.

**Required tests**
| # | Covered in |
|---|---|
| 1–7, 10–17, 19 | `tests/integration/repository.test.ts` |
| 8, 9, 20 (the seven earlier regressions on stored applications) | `tests/integration/regressions.test.ts` |
| 10, 17, 18, cross-origin, cookies, log contents | `tests/integration/api.test.ts` |
| 15 with a real process restart | `scripts/smoke/persistence-walkthrough.mjs` |

Test 14 makes PostgreSQL itself fail with a trigger, once per table. Tests 11 and 13 send 8 and 12 requests at the same time. Nothing in `tests/integration` is mocked.

**Commands and results** (Linux, Docker 29.10.1, Compose 5.8.0, Node 24)
| Command | Result |
|---|---|
| `npm test` | 26 files, **526/526 passed** (489 before + 37 new) |
| `npm run test:integration` | 3 files, **43/43 passed** on PostgreSQL 17.12 |
| `npm run typecheck` / `lint` / `build:web` | exit 0 / 0 / 0 |
| `npm run test:walkthrough` | Both passed: the application at three screen sizes, and the persistence walkthrough (create, fill in, add people, confirm income, refresh, kill and restart the web server, resume, correct, second tab, other browser, frozen database, review) |
| `db:up`, `db:migrate` (twice), `db:seed`, `db:status`, `db:down` | Worked; the second migration run changed nothing |
| Development data after `docker compose restart db` and after `db:down` + `db:up` | Same row count and checksum |
| `db:reset` without or with the wrong confirmation | Deleted nothing. With the right one (run against the test database) it recreated the tables; development data unchanged |
| Browser bundle search | No connection string, password or table names |
| Voice regression: `voice-smoke.mjs --scenario=main` | SMOKE PASSED (real WebRTC, synthetic speech, 1 run) |

**Changes to existing tests:** no form-engine test changed. In `tests/application`, one fake store got the new `durable` property, and the test that banned all network use now allows only the store to call the application's own API. `application-walkthrough.mjs` starts its own server on the test database and uses the new start screen.

**No voice, harness, Mastra, `env.ts` or voice page file changed.**

**Limitations**
- Tested on Linux only. Windows and macOS use the same commands but were not run. An existing local PostgreSQL was not tested either.
- Demo sessions are not a login: whoever has the cookie has access, and clearing cookies loses access for good. Expired sessions and their applications are not cleaned up.
- If the very first "Start" request loses its response, the browser has no session yet, so the retry creates a second application and the first one stays unreachable.
- Drafts from another form schema version are kept but cannot be opened; there is no state migration yet.
- `in_review` exists in the schema but nothing sets it. Archived applications cannot be restored from the page.
- Text typed but not submitted is lost on refresh. Another tab is not updated live; it finds out on its next action.
- With a frozen (not stopped) database the message can take up to about 15 seconds.
- Not production-ready and no HIPAA claim: no encryption at rest, rate limits or retention policy.

**Review status:** awaiting owner and independent review. Still open from earlier tasks: the 14 form ambiguities and the microphone tests for TASK-002.2 and TASK-002.3.

## 2026-12-15 — TASK-003C.1 Integration-boundary hardening — implemented, awaiting review

**Commit:** on `main`, after `dda708e`. SHA reported in the review handoff. TASK-003D not started. Contract: [INTEGRATION_CONTRACT.md](INTEGRATION_CONTRACT.md).

| Requirement | Result | Regression tests |
|---|---|---|
| Trusted execution context | Typed, voice and EMR contexts that only server code can create. Look-alike objects, a channel that does not match the actor, and spoken input without a context are refused | `integration/boundary` "trusted execution context", `application/boundary` |
| Voice authorization contract | Single-use grant, then a binding to one application that is checked on every operation. Cookie path unchanged | `integration/boundary` "binding a voice session", "HTTP boundary" |
| Session before creation | New `/session` route; creating without a session is refused | `integration/boundary`, `application/reconcile-ui`, browser walkthrough |
| Conflicting creation request IDs | Refused with `REQUEST_ID_REUSED` | `integration/boundary` "creating an application" |
| Reconcile after an unclear failure | The page asks about that exact command and sends nothing else until it knows | `application/reconcile-ui`, `integration/boundary`, browser walkthrough |
| Complete trusted origin | Scheme, host and port against `APP_ORIGINS`, plus the Host header | `integration/boundary` "HTTP boundary", `application/boundary` |
| Clarification reasons | Five fixed codes; a test keeps them equal to the form engine's | `application/boundary` |

**Commands and results**
| Command | Result |
|---|---|
| `npm test` | 28 files, **543/543 passed** (526 existing, unmodified, + 17 new) |
| `npm run test:integration` | 4 files, **72/72 passed** on PostgreSQL 17.12 (43 existing + 29 new) |
| `npm run typecheck` / `lint` / `build:web` | exit 0 / 0 / 0 |
| `npm run test:walkthrough` | Both passed. New steps drop the real server's answers after it has saved: creating leaves exactly one reachable application, and a saved answer is recognized |
| `npm run db:migrate` on the development database | Applied `0002_integration_boundary.sql`; applications unchanged (same checksum) |
| Voice regression: `voice-smoke.mjs --scenario=main` | SMOKE PASSED (real WebRTC, synthetic speech, 1 run) |

**Change to existing tests:** the 43 PostgreSQL tests are all kept with their checks. The setup in `tests/integration/api.test.ts` now starts a session before creating an application, because creating without one is refused on purpose. The cookie checks therefore read the session response.

**After pulling:** run `npm run db:migrate`, then restart `npm run dev:web`.

**Limitations**
- No voice route redeems a grant yet, and nothing in the page asks for one.
- That a spoken "yes" belongs to the current call and value is a duty of TASK-003D; the repository cannot check it.
- A request still on its way to the server when the page asks is not seen by that check. If it arrives later, the revision check stops the next action and shows the latest state.
- Ended bindings and unused grants are not cleaned up.
- The limitations of TASK-003C still apply, except the unreachable duplicate application, which is fixed.

## 2026-12-16 — TASK-003D Persistent voice-assisted application — implemented, awaiting owner microphone test and review

**Commits:** on `main`, after `48e30e1`. SHAs reported in the review handoff. TASK-004 not started.

**Completed**
- D1, D1.1: voice calls on saved applications through single-use grants. The race in which a command could commit after its voice permission had ended is reproduced and closed: 7 of the 9 tests in `tests/integration/revocation.test.ts` failed on `48e30e1`.
- D2–D4.1: one tool layer for Realtime and the Mastra text agent, context built for each reply, grounding per answer type, and confirmation only after a read-back heard in the same call.
- D5, D6: household members and repeatable entries, conditional navigation, the voice panel in `/application`, and sync between voice and screen.
- D7: deterministic, PostgreSQL and live evaluations.
- Design: ARCHITECTURE.md, "Voice on a saved application". Duties and confirmation rules: INTEGRATION_CONTRACT.md.

**Voice support by answer type**
| Type | Voice | Evidence |
|---|---|---|
| Names, yes/no, single choice, several choices, dates, numbers, money before taxes, references to people, short text, phone, address | Yes | Deterministic tests. Not every type has its own live scenario |
| Email | Yes | Deterministic tests only; **no live scenario covers it** |
| Social Security, immigration document, Medicare and account numbers; signatures | No | Screen only, by rule |
| Employer questions, Appendix A/B/C/E details, voter choice | No | Screen only |
| Removing a person or entry | No | Screen only, where the effects are shown first |

**Commands and results on the final code** (Linux, Node 24)
| Command | Result |
|---|---|
| `npm test` | 34 files, **773/773 passed** |
| `npm run test:integration` | 6 files, **93/93 passed** on PostgreSQL 17.12 (72 existing + 21 new) |
| `npm run typecheck` / `lint` / `build:web` | exit 0 / 0 / 0 |
| `npm run test:walkthrough` | Both passed |
| `npm run eval:voice-application -- --only=A` (scenarios 1, 2, 3, 8) | **20/20 checks** |
| `npm run eval:voice-application -- --only=B,C` (scenarios 4, 5, 6, 7, 9, 10, second tab) | **21/21 checks** |
| `voice-smoke.mjs`, scenarios `main`, `silence`, `noise`, `negative` | 4/4 passed, 1 run each |
| `name-eval.mjs` (15 cases) | 13/15 correct, **no false name recorded**. See below |

The live evaluations use real Chrome, WebRTC, OpenAI Realtime, Mastra and PostgreSQL. **The caller is synthetic TTS and generated noise, not a person.** Each group ran once on the final code.

**Failures on the way**
- Group A passed once early, then failed in three runs (`final3A`, `final4A`, `final5A`) before the final pass: a phone number split by a pause was never accepted, a read-back was skipped, and a correct read-back was not recognized. All three are fixed and have tests. One other run failed because the network was down.
- Final integration run: 1 of 93 failed first. The assistant now repeats a skipped read-back by itself, and a TASK-003D test still expected the old order of events. The test now follows the new order and keeps all its checks. If a caller says "yes" just before that repeat, nothing is confirmed, and the value is read once more than needed.
- `name-eval.mjs`: "My first name is Surbhi" without spelling fails as it did in TASK-002.3 (heard as "Serpi"; the app asks for the spelling). "S U R B H I" failed in this run, because the transcriber was unsure of the letters and the app asked again. It passed in TASK-002.3 and in 5 of 5 repeats on this code.

**Latency** (ms; observations, not targets)
| Measurement | Group A | Groups B, C |
|---|---|---|
| Speech stopped to first audible reply, browser | median **1909**, p90 2979, n=70 | median **2329**, p90 2803, n=21 |
| Same, TASK-002.3 baseline (first-name flow) | median 2078, range 1284–3457, n=14 | |
| Speech committed to transcript | 513, n=74 | 684, n=22 |
| Accepted turn to reply requested (context, saving) | 21, n=73 | 32, n=21 |
| Tool execution | 21, n=18 | 33, n=5 |
| Database command | 18, n=71 | 30, n=18 |
| First audio, reply without a tool, server | 1455, n=56 | 1792, n=17 |
| First audio, reply with a tool, server | 2134, n=15 | 2806, n=4 |
| Interruption to silence, browser | not measured | 413 and 616, n=2 |

- The first-name flow measured with the same script as the baseline: median 2401, range 1492–3906, n=16. That is slower than 2078. With samples this small the cause is unknown.
- Application context, tools and PostgreSQL add tens of milliseconds. Most of the wait is transcription and the model.
- Interruption to silence over all runs of this task: 79–672 ms, n=8. The targets (below 800 ms first audio, below 200 ms interruption) are **not met**.

**Change to existing tests:** only `tests/application/boundary.test.ts`: `voice-port.ts` was added to the files that may create a trusted context.

**Limitations**
- Not tested with a human voice. Run V1–V15 in HUMAN_TESTING.md.
- English only. Unusual names often need spelling.
- One answer is recorded per reply; further answers in the same sentence are asked for again.
- After four failed tries a question is left for the screen.
- If the voice server crashes, the permission is not returned at once; it expires within 60 minutes. A new call replaces it.
- A real voice in the background can still be taken for the caller. Nothing is confirmed without a read-back and a yes, but that yes is not tied to a particular voice.
- The limitations of TASK-003C still apply. Not production-ready and no HIPAA claim.

**Review status:** awaiting owner and independent review. Still open: the 14 form ambiguities and the microphone tests for TASK-002.2 and TASK-002.3.

## 2026-12-16 — TASK-OBS-001 Mastra observability — implemented on `feature/mastra-observability`, awaiting review

Done in a separate worktree in parallel to TASK-003D.2. This entry stands before TASK-003D.1 only so that the two branches do not conflict at the end of this file.

**Completed:** traces, metrics and logs of the Studio agents and the voice runtime in Mastra Studio, in a local DuckDB file behind an allowlist. Architecture, metrics, privacy, limits, results and screenshots: [OBSERVABILITY.md](OBSERVABILITY.md).

**Shared files changed, all small additions**
| File | Why |
|---|---|
| `voice-session-controller.ts` | Passes each timeline entry and the provider's token counts on |
| `voice-session-manager.ts` | Creates the observer of a session, wraps the backend, passes browser measurements on |
| `core/voice/conversation.ts` | `context_built` now has a duration |
| `server/db/pool.ts` | Publishes the duration of each transaction |
| `server/applications/voice-runtime.ts` | Wraps the repository; records decisions of the text agent |
| `mastra/tools/saved-application-tools.ts` | Places this work below Mastra's tool span |
| `mastra/runtime.ts`, `mastra/index.ts` | Start; port and allowed origins from the existing settings |

**Results:** 940 unit tests, 99 PostgreSQL tests, type check, lint and both builds without errors. 17 live calls with synthetic speech. `eval:voice-application` was **not** run: it needs port 4111, which the other session was using.

**Found, not changed**
- After an ambiguous answer ("Maybe, I think so"), a clear "Yes, that's correct" is refused as well, because the earlier words still count (`hedge`). Seen in every call; TASK-003D.2 is about this.
- The application is loaded twice when a voice session starts.
- `npm audit` reports known problems in dependencies. Not looked into.

## 2026-12-16 — TASK-003D.1 Human testing failures and conversation reliability — implemented, awaiting owner microphone retest and review

**Commit:** on `main`, after `35a8d7e`. SHA reported in the review handoff. **Human acceptance is not complete.** TASK-004 not started; no knowledge base.

**What happened in the owner's test call**
The audit events of that application (no answers in them) show: Emily was confirmed at revision **8**. Revision **9** was the middle name being marked **skipped**, one turn later. Causes, the first two reproduced on `35a8d7e`:

| # | Cause | Fix |
|---|---|---|
| 1 | Only yes/no questions and read-backs were checked after being spoken. All other questions were sent as "ask this in your own words" and counted as asked whatever was said | The server writes every question; the spoken text is checked for the question, person and entry |
| 2 | "What's the next question?" contains "next question", which was on the list of skip phrases. It skipped a question nobody had heard | Such requests repeat the current step and change nothing |
| 3 | A left-out question was not repeated; only read-backs were | One automatic repeat, then a message and a button on the page |
| 4 | Speech starting while a reply was being prepared could produce a second, unneeded reply | Any newer reply replaces the pending one. Found in code and covered by a test; not proven to have occurred in the owner's call |
| 5 | Interrupted yes/no and list questions counted as asked | They no longer do |

**The phrases "Hello, who's on the way?" and "He is abstract."** It remains unknown whether they were spoken. The quality data of a call was kept in memory only and is gone. They recorded nothing: the first saved answer came at turn 8. From now on `VOICE_DIAGNOSTICS_DIR` writes one file per ended call with timings and confidence, never words.

**Read-backs:** the three reviewer findings are fixed. Checks are now per answer type (INTEGRATION_CONTRACT.md). Corrections and answers about another person or job are refused, also when only one has a confirmed answer.

**Respondent paths:** relatives and healthcare staff are recorded as "Someone helping" and an authorized representative as such. "I'm a hospital representative" was read as *authorized* representative before. Appendix C, wording and attribution: table in FORM_ANALYSIS.md. Two engine questions changed ("Should you / the contact person be listed first in the household?", and representatives are not asked whether to name one). No official question, field ID or branch changed.

**Commands and results on the final code** (Linux, Node 24)
| Command | Result |
|---|---|
| `npm test` | 38 files, **905/905 passed** (773 existing + 132 new) |
| `npm run test:integration` | 6 files, **96/96 passed** (93 existing + 3 new) |
| `npm run typecheck` / `lint` / `build:web` | exit 0 / 0 / 0 |
| `npm run test:walkthrough` | Both passed. First run failed on the old question text in the script |
| Live D, the owner's call: helper, empty application, 24 different questions in a row | **5 of 5 runs passed**, 11/11 checks each. Four of them before the last small fixes |
| Live E, staff naming a representative; authorized representative | **2 of 2 runs**, 8/8 each |
| Live A / B, C | 20/20 / 21/21, 1 run each |
| `voice-smoke.mjs`: `silence`, `noise`, `negative` | passed, 1 run each |
| `voice-smoke.mjs`: `main` | **4 of 5 runs.** In the failed one the transcriber was unsure of a clip (0.037), the gate asked to repeat, and the script does not handle that |

In the 8 live application runs after the first, no question or read-back was left out, so the automatic repeat is proven by tests only, not live. In the first run 5 short phrases before a tool call were counted as omissions by mistake; those replies are now silent.

The live caller is **synthetic TTS**, not a person.

**Latency** (ms, live application runs on the final code: A, B, C, D, E twice)
| Measurement | Now | TASK-003D |
|---|---|---|
| Speech stopped to first audible reply, browser, median per run | 1406–1660 | 1909 and 2329 |
| First audio without a tool, server | 1181–1454 | 1455 and 1792 |
| First audio with a tool, server | 2100–2538 | 2134 and 2806 |
| Accepted turn to reply requested | 16–29 | 21 and 32 |
| Interruption to silence | 118 and 136, n=2 | 79–672, n=8 |

Other days and network conditions, so not a controlled comparison. The target of 800 ms is still not met.

**Changes to existing tests**
- Four wording checks in `tests/application` (`reconcile-ui`, `saved-ui`, `ui`) expect the new "listed first" question.
- `tests/voice/conversation.test.ts`: two lines of the scripted assistant use the new wording, and its positioning helper now says the question it moved to instead of the previous one. No expectation changed.
- Test helpers: `talk.ts` got two methods and a narrower "before taxes" check. The `voice-panel` and `voice-session` setups got the new callbacks.

**Limitations**
- An address often needs a second try: the synthetic ZIP code was split or lost a digit in most runs. It was never saved wrong.
- Exact sentences sound less varied. If the model changes a short question noticeably, the user hears it twice.
- If a yes/no question is answered over its last words, it is asked again.
- Attribution works on words ("I was born", "Daniel's is"). A helper who answers about themselves without such words is only caught by the read-back.
- The first person's name is asked even if the contact person is listed first; nothing is copied between the two (existing decision).
- The limitations of TASK-003D still apply.

**Review status:** awaiting the owner's microphone retest (HUMAN_TESTING.md, R1–R10, then V1–V15) and independent review.

## 2026-12-16 — TASK-003D.2 Confirmation recovery, structured answers, noise — implemented, awaiting owner microphone retest and review

**Commit:** on `main`, after `b3b28d4`. SHA reported in the review handoff. **Human acceptance is not complete.** No EMR, knowledge base, redesign or new provider.

### What changed
| Reported | Cause | Now |
|---|---|---|
| Confirmations got stuck (Emily, June) | After an unclear reply the assistant asked again without starting over, so the old words stayed in the evidence. All five reviewer cases were reproduced | Every complete read-back is a new attempt. Three without a yes or no: a Confirm button on the page |
| "Is Yes right, yes or no?" | Wording of that second question | Always the full statement again, with the reason it did not count |
| Addresses could not be completed | All or nothing: one bad digit discarded everything | Parts are kept; only the missing or wrong one is asked. The read-back says if there is no apartment or county |
| Coughs interrupt | Over WebRTC the provider clears the audio at any detected sound. **`interrupt_response: false` was confirmed by the provider and changed nothing** | The page holds sounds back while the assistant speaks until they are clearly speech. Hold-to-talk as an alternative |
| Change announcements | Every notice from the page stopped the assistant, also without a new revision | Only if the current question is obsolete, once, after the edits have settled. No announcement |
| Confirming every answer | - | Names, and amounts with their frequency, are read back together |

### Commands and results on the final code (Linux, Node 24)
| Command | Result |
|---|---|
| `npm test` | 42 files, **1015/1015** (905 existing + 110 new) |
| `npm run test:integration` | 6 files, **97/97** (96 existing + 1 new) |
| `typecheck` / `lint` / `build:web` | exit 0 / 0 / 0 |
| `npm run test:walkthrough` | Both passed |
| `voice-smoke.mjs` main, silence, noise, negative | 4/4, 1 run each |

### Live evaluation
Real Chrome, WebRTC, OpenAI, Mastra and PostgreSQL. **The caller is synthetic speech and generated sound, not a person.**

| Scenario, last code | Runs passed |
|---|---|
| F, the stuck confirmations | 1 of 1. Before the last fixes 5 of 6; the first one found problem 1 below |
| E, staff and representative | 1 of 1, before the last fix |
| N, noise | Compared below; before the last two fixes, which do not concern sound |
| G, addresses | 2 of 2, before the last fix, which concerns corrections split by a pause |
| A, applicant and household | 1 of 1 |
| B, C: job, correction, interruption, edits, second tab | 2 of 3. One could not connect: a tab left open by an earlier run held one of the three call slots |
| D, the owner's journey, 24 questions | 3 of 3 |
| H, hold to talk | 1 of 1; silent 535 ms after pressing |

Failures that led to fixes, each with a regression test:
1. "Yes." was recorded as June's relationship, and then confirmed.
2. A correction that was not understood after the last question was passed over without a word.
3. An address repeated with a ZIP code that was too short fell back to the old, wrong one. The read-back showed it each time.
4. A correction split by a pause lost its first half and was refused.

"Is that is right?" cannot be spoken by the synthesizer (it became "That is right"). That exact wording is covered by tests only.

### Noise: automatic (A) and filtered (B)
Sounds one second into a five-second question. Times the assistant was cut off:

| Sound | A: provider | B: page filter |
|---|---|---|
| Voiced cough | 2 of 2 | **0 of 2** |
| Three coughs | 2 of 2 | **0 of 2** |
| Throat clearing, voiced | 2 of 2 | 2 of 2 |
| Television | 2 of 2 | 1 of 2 |
| Toddler babble (A from an earlier run) | 2 of 2 | 1 of 2 |
| Nearby conversation, quiet | 0 of 2 | 0 of 2 |
| Keyboard, door, generated cough and throat noise | 0 of 8; never detected, so no evidence for either | 0 of 8 |
| **Genuine: a sentence** | 2 of 2 | 2 of 2 |
| **Genuine: "Stop."** | 2 of 2 | **0 of 2** |
| Beginning of speech to silence | not measured; 126-162 ms after detection | **1095-1375 ms**, n=3 |
| Short yes/no, normal and quiet, assistant silent | 8 of 8 | 8 of 8 |
| Application changed by a sound | never | never |

Coughs and babble came from a speech model; they are not recordings. Small samples.

C, hold to talk, works in both. Tuning only the provider's detection threshold was not measured.

### Fewer confirmations
| | One by one | Grouped |
|---|---|---|
| Scripted section, 33 questions: read-backs | 23 (13.9 per 20) | 20 (12.1 per 20) |
| Same: caller turns | 56 | 53 |
| Live journey, 24 questions: read-backs | 16 (13.3 per 20) | 14 (11.7 per 20) |
| Same: caller turns / seconds | 42 / 414 | 40 / 395 |
| Repeated attempts / wrong confirmations | 0 / 0 | 0 / 0 |

The saved answers are identical. **The gain is small**, because most questions are yes/no questions that open others and must be confirmed at once.

### Latency, alone on the server (ms, median / p90)
First audible reply 1236 / 2135 (n=39) grouped, 1397 / 2395 (n=41) one by one. TASK-003D.1: 1406-1660 per run. The 800 ms target is not met.

### Changes to existing tests
- `tests/integration/voice-session.test.ts`: after a notice from the page the stop is awaited, because the database is read first.
- `tests/application/voice-panel.test.tsx`: one check waits for the effect; it failed once under load.
- `talk.ts`: each simulated call has its own command IDs, as real calls do.

### Limitations
- One short word does not interrupt. Real voices that last long enough (television, people, toddlers) do. This is not speaker recognition.
- Without AudioWorklet support the microphone is connected directly, as before.
- "confirm_on_review" and "manual_only" are implemented and tested, but no question uses them.
- The collector is used for addresses only.
- An address often still needs one more reply for the ZIP code.
- A tab that disappears without closing its call can keep a call slot for up to about two minutes. At most three calls per voice server.

**Review status:** awaiting the owner's retest (HUMAN_TESTING.md, S1-S10) and independent review.

## 2026-12-16 — TASK-INT-001 Voice reliability and observability together — implemented on `feature/mastra-observability` (PR #1), awaiting review and owner microphone retest

**Ancestry:** merge `15f6e3d` of `594cf32` (TASK-OBS-001) and `fd2b67d` (`main`, TASK-003D.2), common ancestor `b3b28d4`. Not merged into `main`. **Human acceptance is not complete.**

**Conflicts:** none in the text. Five source files were changed by both sides and reviewed by hand. Three things did not fit although Git merged them: `assistant_stopped` had become `interruption`, confirmations had their own attempt numbers, and four new kinds of events and measurements were ignored by the telemetry. No package was changed.

**Group confirmation:** 16 cases were written first and run on the unchanged code; 4 failed.
| Found | Now |
|---|---|
| The first answer's result was unclear, and somebody edited on screen meanwhile: the second answer was confirmed at a state the user had never heard | Saving stops; the rest is read back again |
| A partly saved group was reported to the model as confirmed | Reported as incomplete |
| "CONFIRMED and saved" next to "Nothing was recorded", or while the result was unknown | Only one true statement |

It stays one command per answer. When an atomic command becomes necessary: DECISIONS.md.

**Addresses and recovery:** 11 further cases from the checklist; all passed without a change.

**New events:** result of a group, start and parts of an address, answers left for or confirmed on the screen, possible speech, talk button. They change nothing in a call; a test compares what is sent and saved with telemetry on, off, failing and full.

**Results:** 1,089 unit and 106 PostgreSQL tests, type check, lint, both builds and both walkthroughs without errors. 14 of 15 live runs passed. Details, the failed run, noise, speed and screenshots: [OBSERVABILITY.md](OBSERVABILITY.md).

**A mistake on the way:** `test:walkthrough` pauses the database container of the Compose project. In this worktree that was the test database of the *other* checkout, for about 40 seconds. Nothing was lost. The worktree now names its own Compose file, and the script refuses to pause a database it is not testing.

**Limitations**
- One short word ("Stop") does not interrupt with the filter; voiced coughs, television and people nearby can.
- Names spelled with long pauses are split into several turns and refused.
- The limits of TASK-003D.2 and those listed in OBSERVABILITY.md still apply.


## 2026-12-17 — TASK-COST-001 Cost engineering — implemented on `feature/cost-engineering`, awaiting review and owner decisions

**Paid API use in this task: $0.** No live call was made. The worktree has no API key.

**Investigation:** the owner's call of 17 December cost an estimated $5.15 in 29.5 minutes. 47 of 214 replies, the ones that get the whole conversation again, made up 71% of the replies' cost. The billed amount is not known here. Evidence, gaps and options: [COST_ENGINEERING.md](COST_ENGINEERING.md).

**Added**
- `src/cost/`: prices, session ledger, report, analysis of one call, and the gate for paid scripts.
- Cost, tokens by kind, cache and purpose on every reply and session in the traces; new metrics; `cost:report` and an extended `obs:report`.
- All eight scripts that reach OpenAI stop without `--paid --max-usd=N`. `npm test` and `test:integration` remove the API key.
- Testing policy in `AGENTS.md` and `CLAUDE.md`; own ports and databases for this worktree.

**Not changed:** model, instructions, history, confirmations, read-backs, interruption, database schema, packages.

**Bugs found while testing this work, all fixed:** output tokens of transcripts were not priced, because the provider gives no breakdown for them; an unknown transcription cost was printed as $0.00; the label `model` was hidden by a storage column of the same name.

| Check | Result |
|---|---|
| Unit tests | 1,126 passed, 37 of them new |
| PostgreSQL tests | 106 passed |
| Type check, lint, web and Mastra builds | no errors |
| Both browser walkthroughs, no provider calls | passed |
| Report read from a real Mastra server and DuckDB file | one **mocked** call, and read-only the owner's recorded call |

**Limitations**
- **No real call has been recorded with the new fields yet**, so human and test labels are only tested with mocked events.
- The eight paid scripts were only run without their approval flags, without a key and without network. All stopped with code 2 and wrote nothing. What they do after approval was not run.
- In storage, a mocked reply that started and ended in the same millisecond lost its details. All 214 replies of the real call have theirs.
- The savings in the roadmap are arithmetic, not results.

**Review of PR #2, 2026-12-17 (still $0):**

| Found | Now |
|---|---|
| Without OpenAI's split of cached tokens, all of them were taken as text and the amount was called complete. The rest costs $4 or $32, so it could be far off. The $5.15 is not affected | An assumed split with the lowest and highest possible amount, marked `uncertain` |
| Incomplete amounts were called lower bounds | "Incomplete", without a claim in either direction |
| Two scripts started together could both use the same free budget | Checked and reserved under a lock; 8 processes at once reserved exactly the limit |
| Unreadable lines in the estimates were skipped, so spent money could be missed | Nothing starts |
| The printed command could stop at a default limit halfway | It names every limit that must be raised |

## 2026-12-17 — TASK-COST-002 Bounded context — implemented on `feature/context-cost-optimization`, awaiting review and live check

**Paid API use in this task: $0.** No live call was made. The worktree has no API key.

**Added:** `VOICE_CONTEXT=bounded` (experimental, default `full`). Replies get references to the items their question needs, plus the server's own state. If the server cannot tell what is needed, or OpenAI refuses the selection, the reply gets everything and the reason is recorded. Details, limits and the proposed live check: [CONTEXT_OPTIMIZATION.md](CONTEXT_OPTIMIZATION.md).

**Results**

| Check | Result |
|---|---|
| Unit tests | 1,192 passed in both modes, 55 of them new |
| PostgreSQL tests | 106 passed in both modes |
| Type check, lint, both builds, both browser walkthroughs | no errors |
| Setting off, compared with the commit before | the same 199 events in a scripted call |
| Same synthetic calls in both modes | the same saved commands |
| Estimated cost of the same calls | 49% to 72% less |

**Limitations**
- **How well the real model understands with less context is not known.** The mocked model always calls the right tool.
- OpenAI's documentation does not say whether audio and tool items can be referenced. If not, calls fall back to the whole conversation after two refusals, and nothing is saved in cost.
- Tokens and dollars are estimates. Speed was not measured.
- The first-name test and the Studio text agent always use everything.

## 2026-12-17 — Repository-wide testing policy — implemented on `feature/free-test-policy`, awaiting review

**Paid API use: $0.** Live tests were skipped.

**Added:** `test:unit`, `test:e2e`, `test:all`, `test:paid:plan` and `test:paid`; the older commands still work. All free commands run behind a guard: provider keys are empty, only this computer can be reached, and a refused attempt fails the run. Live scripts refuse to run in CI unless a person started the workflow. Rules in `AGENTS.md`, `CLAUDE.md` and `README.md`.

**A gap found while testing:** the first version of the guard let Node's `https` through. A few requests without key or data reached the front page of api.anthropic.com. Fixed. fetch, http, https, tls, http2, WebSocket, plain sockets and the OpenAI library are now each tested, with addresses that do not exist.

**Limits**
- The guard covers Node and the pages opened in the browser walkthroughs. A program in another language started by a test would not be covered.
- `npm run dev:mastra` is not a test: a person who starts a voice call there uses the real key and pays.
- The browser tests contain no voice call with a mocked provider. Mocked calls are tested below the browser.

**Review finding, TASK-INT-002 (still $0):** importing the helpers of the guard also switched it on. `test:paid` would have started an approved live test with an empty key. The main live script, `application-voice-eval.mjs`, would also have lost its key and its network by itself, through `_test-server.mjs`. Nothing was spent or exposed: live tests would only have failed. Now only `no-paid-providers.mjs` switches the guard on; the helpers are in `provider-guard.mjs`. `test:paid` also refuses to start without a key or from inside the free tests. Tested with invented keys and a mocked subprocess. **No approved live run has been made with this command yet.**

## 2026-12-17 — TASK-003E Voice experience and UI redesign — implemented on `feature/ui-experience`, awaiting review

**Paid API use: $0.** Live tests were skipped. The worktree has no API key.

**Added:** `/application` as conversation and form side by side, with full-screen voice and one view at a time on small screens; a sphere driven by the events of the voice session; a form that follows the current question; household, review, welcome and recovery screens; a dark form; a simulated demo at `/application/demo` that runs the real conversation rules. How it works, how to run it, accessibility and limits: [UI.md](UI.md). Screenshots: [images/ui](images/ui).

**Not changed:** voice server, Mastra, harness, prompts, context, confirmation rules, form engine, database, cost and observability code (`src/core`, `src/integrations`, `src/server`, `src/mastra`, `src/observability`, `src/cost`, `db`, `forms` have no changes).

**Changed in the voice hook (browser):** `interrupt`, `pause` and `resume`, built from existing endpoints. The "connection unstable" message disappears when the connection is back.

**Results**

| Check | Result |
|---|---|
| Unit tests | 1,274 passed, 42 of them new; also with bounded context |
| PostgreSQL tests | 106 passed in both modes |
| Type check, lint, web and Mastra builds | no errors |
| Application and persistence walkthroughs | passed |
| New UI walkthrough: demo and mocked provider at 1440x900, 1180x820, 820x1180 and 390x844; reduced motion | passed |
| axe, WCAG 2.2 A and AA rules, on those screens | no findings left; three kinds were found and fixed |
| Requests sent by the demo | none |

**Existing tests that were changed, to be reviewed**
- The UI tests and walkthroughs open a section by its title, because the separate list of sections is gone. One voice test presses "Answer" first. Their assertions are the same.
- The test of paid scripts has one named exception for the mocked walkthrough, with its own check.
- The test of Compose files expects five checkouts instead of four.
- One observability test got 20 seconds instead of 5. It also ran out of time before this task on a busy computer; alone it takes 1.3 seconds.

**Still needs a live check:** one call with a real microphone in the new page: start, interruption, pause and resume, sound in every view, noisy place.

**Review of PR #6, 2026-12-17 ($0).** PR #5 is in main and in this branch.

| Found | Now |
|---|---|
| Live scripts looked for the old wording ("End voice", "Assistant is speaking", "Noisy place", "Show all", "Answer this on screen") | Test IDs behind one driver for two scripts of `/application`. The third, `bounded-context-check.mjs`, is being changed on the benchmark branch, so the two button names it uses are kept and tested. Their steps are done in the free walkthrough with a mocked provider |
| Paid scripts were found by three phrases and counted | Found by what they can do, also through a helper, and compared with the list of live tests. Compose files: no fixed count |
| Speech kept by the speech gate was sent after Pause or Mute. Shown by measuring the outgoing track | The outgoing track is closed too |
| A press or its timer outlived pausing, ending, a change of mode or of layout | One state and one rule. 600 presses in random order, and the cases one by one. The previous hook fails 10 of these 22 tests |
| On phones the small bar had no Mute and no End | Mute (or Hold to talk), Pause and End, with words |
| Answers read back together had one "Change it" for the first | "Change" for each. If one is corrected, the others stay unconfirmed and are still shown |
| Demo parts and the "Review" tab were cut off on phones | Both fit; the walkthrough checks for controls cut off at the edge |

Also: larger sphere, the person asked about is shown larger and marked in the list of people. **Muting now also drops speech the gate had not passed on yet.**

**Free tests after the review:** 1,381 unit and 106 PostgreSQL tests, the same with bounded context, all three browser walkthroughs, typecheck, lint, both builds. Rehearsal of `bounded-context` with five scenarios.

**Together with the benchmark branch (`5cac3f3`), tried in a temporary worktree and not committed:** unit tests, its rehearsal of whole calls with a stand-in for OpenAI (five scenarios, nine faults), and all walkthroughs pass on this page. Two conflicts to resolve in that branch after this one is merged:
- `docs/TASKS.md`: keep both parts.
- `tests/cost/budget.test.ts`: keep the discovery from main and add its exception: `.filter((f) => f !== MOCKED && f !== route)`, with its three lines about `fake-route.mjs`.

## 2026-12-17 — TASK-COST-002.1 Live findings, unknown usage, repeatable check — implemented on `feature/bounded-context-compatibility`, awaiting review

**Paid API use in this task: $0.** The live call described here was approved and made before it (recorded: $0.0938, incomplete).

**Live check, step 1:** OpenAI accepted all four bounded replies; no fallback, no wrong save. Details and limits: [CONTEXT_OPTIMIZATION.md](CONTEXT_OPTIMIZATION.md).

**Missing token counts:** OpenAI reports no or too little input for many silent replies, in full context too. The first report after the live call said this happened in 1 of 42 earlier tool replies, which made it look special to bounded context. With the recordings of 16 December it is 60 of 92 silent replies. Details: [COST_ENGINEERING.md](COST_ENGINEERING.md).

**Changed**
- Such input is "unknown" in traces and reports. Replies with too few reported tokens were called complete before. `total_tokens` is checked.
- A selection records the kinds of its items, so a test can show what was accepted.
- New live test `bounded-context` with five scenarios and a free rehearsal. `test:paid:plan` uses the ports of the checkout.

Defaults, model, instructions, confirmations and saving are unchanged.

**Limits**
- The new script has only been rehearsed. It has not made a call.
- Mocked dialogues show that the server does the right thing when the model does. They do not test the model.
- The mocked caller and the plausibility limit were fitted to `gpt-realtime-2.1`.

**Tests that failed by chance, fixed:** a privacy test looked for the invented house number "4711" and sometimes found it inside a random trace ID (80 repeated calls: every match was inside an ID, none was a leak). It now leaves out whole IDs only. Unit tests may take 20 s instead of 5 s, because two long ones ran out of time when all files ran at once.

**Free tests:** 1,265 unit and 106 PostgreSQL tests in both context modes, both browser walkthroughs, type check, lint and both builds pass.

**Review of PR #5, 2026-12-17 ($0):** all six findings were confirmed and fixed.

| Found | Now |
|---|---|
| The check for too few input tokens used numbers of `gpt-realtime-2.1` for every model | Only measured models are judged; the report says when one was not |
| Usage was compared by input only | Ten counts per reply, and missing, unmatched or repeated replies |
| A scenario that failed was caught, and the rehearsal still reported success | It fails, also if a scenario is missing without an error. Shown with a scenario broken on purpose |
| The time limit's timer was never cleared, and ending a call twice came back before it was over | One ending that everybody waits for; the page must show that the call is over |
| Wrong saves were looked for in the last state only | Every revision in the application's history |
| People and jobs were recognized by name | By record ID |

The new parts of the live script have been rehearsed, not used in a call.

**Budget reservations, 2026-12-17 ($0):** checked before the merge, and it was a real fault.

| Found | Now |
|---|---|
| The reservation was given back although the end of the call was not confirmed, or the script stopped or crashed during it | It stays counted in full, and the run starts no other call |
| "Start voice" on the page was taken as proof, but it appears also when hanging up failed | Only `call_hangup` or `call_already_ended` from the server counts |
| Two older paid scripts gave it back before hanging up, two never | All of them use the same proof |

Free tests: 1,308 unit and 106 PostgreSQL in both context modes, both browser walkthroughs, typecheck, lint, both builds, rehearsal of the five scenarios. Live tests: none. Not shown: the new ending in a real call.

## 2026-12-17 — TASK-COST-003 Model and effort benchmark — on `feature/model-benchmark`, one live call

**Paid API use: $0.** No results: no live call was made.

**Added:** `OPENAI_REALTIME_REASONING` with a check of the model; model and effort as the provider reports them, next to what was asked for; six configurations and the comparisons between them, one variable each; `--config` in the live check. Details: [MODEL_BENCHMARKING.md](MODEL_BENCHMARKING.md).

Defaults are unchanged: without the setting the same requests are sent as before.

**Added after the rest of the task:**
- Five more scenarios (yes/no, group, interruption with noise and silence, change on screen, long call), so that all nine topics are covered.
- One caller for free and live runs. It says yes only if the right answers wait, and otherwise denies and repeats, within limits.
- The judge separates wrong saves, missing answers and wrong proposals that nobody confirmed.
- Measures, acceptance criteria and a report; records with a fingerprint of audio, initial application and program. Unequal calls cannot be compared.
- Budget by model: $0.10 a minute for Mini instead of $0.30.

Found by the tests: after a misheard "No." the first version of the caller would have confirmed the wrong answer itself.

**Checks:** 1,360 unit and 106 PostgreSQL tests in both context modes, both browser walkthroughs, typecheck, lint, both builds, rehearsal of all ten scenarios with `--config=mini-minimal`. Live tests: none. Still needed live: everything about Mini and effort, and the speaking part of the script.

**Live call, 2026-12-17, approved by the owner for exactly this one:** `mini-minimal`, bounded context, `correction`. It failed: 1 of 2 answers, nothing wrong saved, recorded $0.0263. Findings in [MODEL_BENCHMARKING.md](MODEL_BENCHMARKING.md).

**Before it, for free:**
- A benchmark record is a failed one from the start of the call and passes only with all evidence: usage compared, references accepted, checks passed, runner finished.
- The configuration is checked before the caller speaks. The check prepared earlier could never have worked: OpenAI sends the session's configuration to the browser only, not to our server.
- `npm run benchmark:rehearse`: whole calls with a stand-in for OpenAI, and nine faults that must be noticed. All are.
- The known issue with "Yes, that's correct." outside a confirmation is reproduced in a test and not fixed.

Checks before the call: 1,375 unit tests and one expected failure, 106 PostgreSQL tests, in both context modes; both walkthroughs, typecheck, lint, both builds.

## 2026-12-17 — TASK-REL-001 Conversation recovery — implemented on `feature/conversation-recovery`, awaiting review

Cause: the first live benchmark call (PR #7). Mini sent a malformed `correct_answer`; the application then lost the change and took "900 dollars before taxes" for a city. All of it was reproduced for free, and none of it depends on the model.

| Root cause | Now |
|---|---|
| The wish to change an answer existed only in the model's tool call. When that was refused, the next reply was the open question | The conversation keeps it (`wish` in `conversation.ts`). Next reply: "Sorry, that change didn't go through, so nothing was changed yet. For Sample Bakery: How much do you earn ...?" If several answers fit, it asks which one |
| The same after "which one is meant?": "Sample Bakery." went to the open question | It completes the change |
| The address reader joined all sentences since its question, also the one about the pay | Sentences that asked for another change are left out |
| Parts of an address were whatever was left over: "Dollars Before Taxes", "Need To Change Pay", "March 4th", "Correct" | `plausible.ts`: a reply that is completely another kind of answer is not taken, and the user hears why |
| Names, free text, counts, partial dates, amounts and phone numbers had the same gap: "dollars before taxes" as a name, 1988 as a number of babies, digits of an amount in a phone number | The same check for each type. Questions that ask for such words still get them |
| An amount or a date could become a new household member | Refused |
| "correct" always counted as a wish to change, and "yes" matched every saved "Yes" | `intent.ts` tells agreeing from asking. Yes and no no longer find answers |
| The model's reference decided which answer was opened: "change my name" fits four answers, and any of them was accepted. Two jobs at the same employer could not be told apart | Only the user's words decide (`target.ts`). If several fit, the user is asked, and the model cannot answer for them. Found in the check before the merge; the first version of this PR still let the model choose between equal matches |
| A change during answers that are confirmed together was asked for only after the group | The change comes first, then the group goes on |

Also fixed: "March 2006" was refused where the form takes a month and year. Place names keep small words ("King of Prussia").

Unchanged: grounding of every value, read-back, the user's own yes, revision checks, models, defaults. No additional model call.

**Tests:** written first; 98 of 185 failed before the change, and 20 of 30 tests about the target before that was fixed. Then 1,527 unit and 106 PostgreSQL tests in both context modes, both browser walkthroughs, typecheck, lint, both builds: pass. Live tests: none. API spend: $0. The provider was mocked.

**Not covered**
- Real models and real speech. Why Mini's arguments were malformed is still unknown; the next call will record the kind of fault.
- A wrong answer of the right kind, such as another city, is found only by the read-back.
- English only. A place called "Correct" or "March 4th" has to be typed.
- Requests in words that no question uses ("my job at Sample Bakery") lead to a question. It is one more turn, on purpose.
- A change with the amount in the same sentence has to be said again after a failure: the amount is asked for, not reused.

### TASK-COST-003, scenarios version 2 — 2026-12-17, on `feature/model-benchmark`

- TASK-REL-001 is in `main` (PR #8) and in this branch.
- A scenario that was completed after help passes (owner). Clarifications, extra time, extra cost and malformed calls are reported apart.
- One approved live call, `mini-minimal`, `correction`, version 2: passed at the first attempt, $0.0246 recorded.
- The caller repeats a lost request once and answers a question about the new value. First-attempt and recovered answers are counted apart.
- The failed live result is kept in `docs/benchmark-results` and belongs to version 1.
- The test that was expected to fail ("Yes, that's correct.") is now a passing one.

**Tests:** 1,603 unit and 106 PostgreSQL in both context modes, both browser walkthroughs, typecheck, lint, both builds: pass. `benchmark:rehearse`: good run, malformed tool call recovered, all 9 faults noticed. Live tests: 1 call, passed. API spend: $0.0246 recorded, possibly about $0.002 more.

### TASK-COST-003, live batch — 2026-12-22, on `feature/model-benchmark`

- First, free: the stand-in for OpenAI now plays audio for a realistic time and can be interrupted. Before that, `interruption` could not be rehearsed. Then the rehearsal of all eight scenarios passed, as did the fault rehearsal and the free tests (1,603 unit tests, lint).
- Live, approved: eight scenarios, at most 8 calls, $2.20. `address` passed, `spelling` failed, and the batch stopped. Nothing wrong was saved; the end of both calls was confirmed. Cause: the input gate drops a second unclear turn without a reply. The model was not at fault.
- Spent: $0.0434 recorded, of which $0.0047 was for recording caller sentences. Six scenarios were not called.

## 2026-12-22 — TASK-REL-002 Unclear speech — implemented on `feature/input-gate-recovery`, awaiting review

**Root cause.** In the live `spelling` call, "Emily, E, M, I." came in two turns, and the transcriber was unsure of the second. The gate asked to repeat. The caller went on with "L, Y.", which was unsure as well, and the gate dropped it without a reply under the rule "never ask twice without an accepted turn in between". The caller heard nothing, and the call ended. The model was not involved.

| Before | Now |
|---|---|
| The second unclear turn in a row was dropped silently | Short unclear turns get up to three replies in a row: "Sorry, I didn't catch that." / "Sorry, I still didn't catch that. You can spell it slowly, one letter at a time, or type it on screen." / "... You can type it on screen at any time, or try once more." Each time with the same question. Then the assistant waits until something was understood |
| A long sentence of unsure words (television) could be accepted | It is unclear, and a second one in a row gets no reply |
| A spelling counted over two turns at most, and "M." alone was taken for a hum | The conversation collects a spelling for one question of one person, one letter or a few at a time, without a limit: "Got it: E, M. Please go on." Corrections ("No, N.", "M, sorry, N.", "start over") work. It is complete with "that's it" or when it is as long as the name said; then it is grounded letter by letter and read back. While a name is asked for, the gate takes single letters for letters; elsewhere they are still noise |
| The count of unclear replies ran on when the question changed on screen | It counts per question, person and change: an answer on screen starts it again, an unrelated change does not. After the last reply the page is told which question's box to point to (`typeOnScreen`) |

Unchanged: what the gate rejects as noise, silence, coughs, clicks and phantom phrases; grounding, read-back and confirmation (an unclear yes still confirms nothing, and the read-back is said again); revisions; interruption; the current question, person, pending answers and a change being asked about. No additional model call: the replies are fixed text and the current question.

**Review (same day):** single letters, the count per question and the limits as settings. 14 new tests failed before; 1,566 unit tests now pass.

**Final review:** unsure single letters while spelling are asked for again within the limit (they were dropped as a hum). Letters are dropped as soon as the question, person or change being asked about is another, also if the same question comes back; an unrelated change on screen keeps them. The test for this found that a stale letter could be taken for the name said before the spelling; a name now only comes from the same visit to the question. 3 of 4 new tests failed before; 1,570 unit tests now pass.

**Tests:** written first; 7 of 22 failed before the change, among them the replay of the failed call in both context modes. After the final review 1,570 unit and 106 PostgreSQL tests in both context modes, both browser walkthroughs, typecheck, lint and both builds: pass. Live tests: none. API spend: $0.

**Not shown:** real speech. Whether the transcriber hears spelled letters well enough, and whether three unclear replies are pleasant, needs a live call and a person.

### TASK-COST-003, live `spelling` after TASK-REL-002 — 2026-12-22

Approved: one call, $0.20. **Failed:** 0 of 1 answers, nothing wrong saved, $0.0302 recorded. Both unclear turns were answered. The spelling was not collected because a turn ending in a letter without punctuation ("Emily, E") does not start one, and letter groups were transcribed with low confidence. The model was not involved. Details in MODEL_BENCHMARKING.md, live result 5. No other call was made.

## 2026-12-22 — TASK-REL-003 The life of a spelled name — implemented on `feature/spelling-lifecycle`, awaiting review

**Root cause** of the second live spelling failure (#7, live result 5): a turn that ended in a letter without punctuation ("Emily, E") did not start a spelling. So the spelling had no name and no length, and the caller's repetitions were added to the old letters. A part that was unclear was simply missing, and the whole question was asked again.

| Before | Now |
|---|---|
| Punctuation decided whether a turn started a spelling | Letters alone, or a name followed by letters that begin with its first letter: "Emily E", "Emily, E,", "Emily, spelled E M", "her name is Emily, E M I", "E. M. I.", "E-M-I-L-Y", "Em" next to single letters. Not "Emily, I think" or "E as in Edward" |
| An unclear group of letters was lost, and the whole name was asked for again | It is a gap at its place: "Sorry, I didn't catch those letters. I have E. Which letters come after E?" Letters said before that question was heard go after the gap; letters said after it fill it. Repeating the letters around the gap fills nothing |
| A doubtful letter made the whole name fail at the end | "I'm not sure about the fourth letter. Which letter is fourth?" The next letter replaces exactly that one |
| Repetitions were appended | The name said again starts over, as does "start over". The whole spelling again replaces it. An overlap ("E, M, I" then "I, L, Y") is merged only if the name's length proves it; too many letters: "Please spell it again from the start." Without a name, letters stay as said ("Lulu", "Anna") |
| Every turn was acknowledged with the full instructions | The first time "Got it: E. Please go on ..."; then only the letters, with a reminder every fourth time |
| No limit | 40 letters or 30 turns, then the screen |

**Last review:** an answer to "Which letters come after ...?" is now put into the gap only where that is the one possible reading. Every way it can fit is considered: as said, or with letters at either edge said again. A letter next to the gap that looks like a repeat may be a double letter ("Anna", "Hannah"). If more than one reading is possible, or none is, the whole name is spelled again ("Sorry, I'm not sure where those letters go."). Nothing is dropped or reordered. An answer that is shorter than the name leaves the rest of the gap open after the new letters. 9 of 12 new tests failed before.

Unchanged: person, field and change isolation; grounding of the whole spelling, letter by letter; read-back and confirmation; revisions; the input gate's rules. No additional model call.

**Tests:** `tests/voice/spelling-lifecycle.test.ts`: 26 forms that are or are not spelling, 8 splits of the same name in both context modes, an interrupted acknowledgement, gaps, doubtful letters, too few and too many letters, 10 restarts, repetitions and corrections, limits. Also both failed live calls, replayed from their recorded turn splits, gate decisions and timing; transcripts are not stored, so they are reconstructed, with and without punctuation. The second call now ends with the name read back on the caller's third try, and never asks for the whole name again. 1,654 unit and 106 PostgreSQL tests in both context modes, both browser walkthroughs, typecheck, lint, both builds: pass. Live tests: none. API spend: $0.

### TASK-COST-003, plans A, B1, B2 — 2026-12-22

Approved together, at most $1.50, run one after the other on their own. B1 (`long`, bounded) and B2 (`long`, full) passed with 6 of 6 answers; bounded context kept the input of spoken replies level (+5% from first to last third), full context grew it by 84%. Recorded $0.0527 and $0.0606; at the same rate 30 minutes would cost about $0.51 and $0.60, the latter too low. A (`spelling`) failed again, nothing wrong saved, $0.0245. Spent: $0.1388 recorded including caller sentences. Details in MODEL_BENCHMARKING.md, live results 6-8.

## 2026-12-22 — Demo integration — on `feature/demo-integration`, awaiting the owner's manual test

The owner stopped automated paid benchmarking and paused spelling work. This branch joins `main`, the UI of PR #6 and PR #7. Conflicts: the task list, and the test that finds scripts able to reach the provider (PR #6 finds them by what they can do; PR #7 added a rehearsal route that only points to this computer). Added for the demo only: a launcher with two configurations and its own ports and database, latency (p50, p90) and provider errors in each session's record, and one line per call in the report.

**Tests:** 1,837 unit and 106 PostgreSQL tests in both context modes, all browser walkthroughs including the UI's, typecheck, lint, both builds: pass. A whole voice call through the new page with the stand-in for OpenAI: pass. Both configurations started (offline, without a key) and reported the right model, effort and context. Live tests: none. API spend: $0.

## 2026-12-22 — TASK-UX-001 Fixes from the first manual call — on `feature/demo-call-ux`

The owner's call (gpt-realtime-2.1-mini, minimal, bounded; 7.9 min, about $0.13) read from its traces (codes only) and from the values typed afterwards:
- Yes/no: 8 answers, each with a read-back; `no_clear_yes` (homeless) and `extra_content` (email wanted) once each. Now streamlined (see DECISIONS.md).
- Email: `NOT_WHAT_WAS_SAID` three times, then typed. The typed address has letters and digits; the reader joined only pieces separated by "dot", "dash" or "underscore". Reproduced with the address's shape; fixed.
- Phone: a pause split the number, the reply was cut off, then `NOT_WHAT_WAS_SAID` twice, then typed. The reader handles every single-turn form tried; the pause is now waited for. Exact words unknown.
- First name: `SPELLING_UNCERTAIN`, `NOT_WHAT_WAS_SAID`, `SPELLING_UNCERTAIN`, then typed. Not reproducible without the words; spelling work stays paused (owner). The transcript of the next call will show it.
- Address: two unclear turns (`low_confidence`), then typed on screen. The input gate is unchanged.
- Household: Person 1's first name was asked after "contact is Person 1 = yes". Now reused.
- "Moving on without confirmation": every such step was either typed on screen (counted as confirmed, `confirmed_on_screen`) or an optional question answered "no" (middle name, suffix, other phone, language, other programs: left blank by design). Nothing was saved without the user's words or typing.

Free tests: `npm run test:all` (1,866 unit, 106 PostgreSQL integration, e2e walkthroughs) and `npm run test:bounded` passed; typecheck, lint and `mastra build` passed. Live tests: none. Estimated API spend: $0. Needs a live check: the owner's manual retest.

## 2026-12-23 — TASK-UX-002 Fixes from the second manual call — on `feature/demo-call-ux-2`

Read from the call's local transcript and its traces (13.5 min, gpt-realtime-2.1-mini, minimal, bounded, about $0.23):
- Interruption: the page's filter held speech over the assistant until 380 ms were clearly voiced, then turned the assistant back to full volume and waited for the provider to detect the replayed audio. 32 possible speech starts, 6 passed while the assistant spoke; held sounds up to 1.4 s never passed. Now the page silences the assistant at once and the server cancels the reply (threshold 280 ms).
- Latency (median 1.05 s to 1.53 s): not the changes of TASK-UX-001. Server planning about 25 ms in both calls. Transcription after speech stop: median 400 ms to 530 ms, and about one turn in five took 1.0 to 1.6 s (provider). Same kind of turn: simple replies 1.00 s to 1.19 s; replies after a tool call 2.04 s to 1.92 s. The pause wait was used on 2 turns (email).
- Dates, address, email, natural answers: see DECISIONS.md.

Free tests: `npm run test:all` (1,877 unit, 106 PostgreSQL integration, e2e walkthroughs) and `npm run test:bounded` passed; typecheck, lint and `mastra build` passed. One run of the unit suite failed once in tests/observability/integration.test.ts because a random metric ID happened to contain a test value ("43004"); it passed five reruns and the next full run. Live tests: none. Estimated API spend: $0. Needs a live check: the owner's manual retest.

## 2026-12-23 — TASK-UX-003 Phone numbers with a prefix — on `feature/phone-capture`

Third manual call: the phone number was refused three times (two groups of five with a pause; the same in words; then in one piece). The transcripts read the same ten digits each time, so the model's value differed; replaying the grounding shows that only extra prefix digits ("+91", "0") give this refusal. The pause itself worked: transcribing the first group took 3.8 s at the provider, and both groups went into one reply. Fixed as in DECISIONS.md; the local transcript now shows the model's refused value. Test numbers are fictional.

Free tests: unit (1,885), integration (106) and `test:bounded` passed; typecheck, lint, `mastra build` passed. e2e: passed in one of two reruns; the other failed one accessibility check (colour contrast of the transcript heading in the mobile demo view, measured mid fade-in), which this change does not touch. Live tests: none. Spend: $0.

## 2026-12-23 — TASK-UX-004 Correcting the answer just given — on `feature/correct-pending`

Session vs_9d520db8: the first name was proposed (revision 7) and waited to be read back with the middle and last names (grouped confirmation: no read-back after each part). While the middle name was asked, "No, the spelling misses the starting S. It is S-H-W-E-T-A." was proposed as the middle name (revision 8): `correct_answer` only takes confirmed answers, so the reply went to the open question, and the clearly spelled name passed its check. Nothing was confirmed by voice; both names were fixed on screen in the next call. Fixed as in DECISIONS.md; tests/voice/correct-pending.test.ts replays the call's words in both context modes and fails without the fix.

Free tests: `npm run test:all` (1,891 unit, 106 PostgreSQL integration, e2e walkthroughs) and `npm run test:bounded` passed; typecheck, lint, `mastra build` passed. Live tests: none. Spend: $0.

