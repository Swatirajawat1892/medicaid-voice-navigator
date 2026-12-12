# Decision log

| Decision | Reason | Status |
|---|---|---|
| Fresh standalone repo | Avoid production coupling and preserve client repo security conventions | Proposed for owner approval |
| One repo, Next + persistent Mastra server/Studio | Reuse same domain services; long-lived realtime sockets | Proposed |
| Direct OpenAI WebRTC | Voice only, simpler path | Done (TASK-002): browser↔OpenAI media is direct; SDP offer/answer goes through the Mastra backend (`POST /v1/realtime/calls` with server key), so no key (not even ephemeral) reaches the browser |
| Mastra core 1.89.0 candidate | User registry output; confirm peer compatibility | Done (TASK-001): installed and pinned exactly with mastra CLI 1.43.0 (peer `@mastra/core >=1.86.0-0 <2.0.0-0`); no unmet peers |
| Synthetic-only data | Existing client uses Vertex AI under BAA; no approval for PHI in OpenAI demo | Required |
| PostgreSQL canonical state | Durable state and deterministic branching | Agreed direction |
| No video/LiveKit | User dropped video; minimize complexity | Agreed |
| PDF P1 | Template permissions and mapping need validation | Conditional |
| npm, exact pins (`save-exact`, `engine-strict` in .npmrc), committed package-lock.json | One manifest, reproducible install, no force/legacy-peer-deps | Done (TASK-001) |
| TypeScript 5.9.3, not latest 7.0.2 | 7.x is the native compiler rewrite; Next 16 typecheck and tooling rely on the JS compiler API. Revisit post-demo | Done (TASK-001) |
| Zod 4.6.7 single copy | `@mastra/core` peer is `^3.25 \|\| ^4`; `npm ls zod` shows one deduped copy | Done (TASK-001) |
| Mastra on its own process (`mastra dev`, port 4111); Next does not import Mastra yet | Matches ARCHITECTURE.md single backend process; Next probes Mastra over HTTP. `serverExternalPackages: ['@mastra/*']` set per Mastra Next.js guide for later imports | Done (TASK-001) |
| No Mastra storage configured yet | Mastra falls back to in-memory storage with a startup warning. PostgreSQL arrives in TASK-003 | Temporary |
| Both dev servers bound to localhost | Mastra defaults to localhost; Next `--hostname localhost` (it listened on the LAN interface by default). Verified with netstat: only `[::1]:3000` and `[::1]:4111` | Done (TASK-001) |
| Disable Next 16 AGENTS.md generation (`agentRules: false`, `experimental.agentUpgrade: false`) | `next dev` appended managed blocks to the owner-approved AGENTS.md, including an instruction for agents to follow CLI upgrade reminders. Next removed its blocks once disabled; AGENTS.md back to original 9 lines. Next prints a `⨯ agentUpgrade` experiments line as a result; harmless | Done (TASK-001), owner may reverse |
| Env allowlist: `APP_MODE` only `synthetic`, `EMR_ADAPTER` only `mock` | Any other value aborts startup; errors name variables, never values | Done (TASK-001) |
| Accept 8 dev-only audit findings (3 moderate, 5 high) | All via `mastra` CLI -> `@mastra/platform`/`e2b` -> `tar`, and `archiver` -> `minimatch`. npm's only fix is downgrading the CLI to 1.13.0 (incompatible with core 1.89). `npm audit --omit=dev`: 0 vulnerabilities. Revisit when the CLI updates | Accepted, owner to confirm |
| ESLint 9.39.5 (not 10.x) + eslint-config-next 16.5.1, flat config, `--max-warnings 0` | Next 16 removed `next lint`. `eslint-plugin-import` peer stops at ESLint ^9, so 10 would leave an unresolved peer. Upgrade to 10 once the bundled plugins support it | Done (TASK-001 follow-up) |
| Realtime model `gpt-realtime-2.1`, voice `marin`, `server_vad` (all env-configurable) | Verified accessible via `GET /v1/models`; `marin` recommended in OpenAI docs; `server_vad` is the documented default. Compare `-mini` and `semantic_vad` in TASK-005 | Done (TASK-002) |
| Studio agent model `openai/gpt-5.4-mini` | Listed in Mastra 1.89.0 model router and accessible with the key; Studio testing only | Done (TASK-002) |
| `openai` SDK 7.74.0 + `ws` 8.23.2 | Spec-generated types and `realtime.calls.create/hangup`; `ws` because Node's WebSocket cannot set the Authorization header the sideband needs | Done (TASK-002) |
| Execute tool calls only at `response.done`, and only if the response completed | Never act on argument deltas; calls in cancelled responses (barge-in) are fenced with `RESPONSE_CANCELLED` | Done (TASK-002) |
| Executor order: idempotency check **before** the expected-version check (TASK brief listed version first) | Otherwise a legitimate duplicate of a call that already succeeded (and bumped the version) would be rejected as stale instead of replaying its result (E11) | Done (TASK-002), reviewer to confirm |
| Store outcomes of in-transaction rejections in the idempotency record | Replays of the same call ID get the same answer deterministically | Done (TASK-002) |
| Confirmation policy: current proposal + delivered read-back (fully played, transcript contains the value) + later finalized user turn + not superseded | Structural, server-enforced guard against false confirmation from silence, interruption, or the model's own assumption. The model still judges whether the reply means "yes" | Done (TASK-002) |
| Playback tracking at output-buffer level | Observed live: one WebRTC output buffer spans consecutive responses, and `cleared` carries the ID of the response that started it. Per-response tracking missed the interrupted read-back | Done (TASK-002) |
| Server requests the opening response on first sideband open | Realtime does not speak first; the AI disclosure must happen at session start. Not repeated on reconnect | Done (TASK-002) |
| Mastra tool wrappers use a pass-through Standard Schema that reuses the strict Zod JSON Schema | Mastra's own validation error echoes raw arguments to the model; with pass-through, the shared executor is the single validator and returns sanitized codes. The model still sees the exact schema | Done (TASK-002) |
| Mutating Mastra tools require an agent turn (`agent.toolCallId` + `runId`) | Direct `/api/tools/:id/execute` and the Studio tool playground have no turn to confirm against; refused with `AGENT_CONTEXT_REQUIRED` | Done (TASK-002) |
| Studio agent uses a fixed server-defined sandbox session; each agent run = one user turn | Same executor and policies as voice, without trusting client `requestContext` | Done (TASK-002) |
| Voice session auth: random 256-bit token per session (hash stored, constant-time compare), uniform 404, max 3 active, 20 min TTL, CORS localhost only, Next proxies `/voice-api/*` only | No end-user auth exists in the demo; this scopes the browser to its own session and keeps Mastra `/api` off the app origin | Done (TASK-002), demo-grade |
| Browser state via 500 ms polling (not SSE) | Allowed first slice per ARCHITECTURE; simplest through the Next rewrite | Done (TASK-002), revisit if needed |
| Browser latency measured with WebAudio on the received stream, reported separately from backend model-event timings | Spec requires actual playback measurement, not model event timing | Done (TASK-002) |
| `playwright-core` 1.66.0 (dev) for a real-audio smoke test with a test-only fake mic playing synthetic TTS | A real end-to-end audio check that does not need a human speaker; clearly labeled as machine speech. No browser download (uses local Chrome) | Done (TASK-002) |
| `npm test` runs Vitest via `scripts/run-vitest.mjs` (drive-letter normalization) | Root cause of the intermittent Windows collection failure: Vitest 5.1.2 loads itself twice when started from a lowercase drive-letter cwd. Reproduced deterministically; fixed and verified | Done (TASK-002) |
