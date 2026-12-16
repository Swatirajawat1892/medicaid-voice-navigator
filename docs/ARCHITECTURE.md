# Architecture

Fresh standalone repository (proposed `medicaid-voice-navigator`), no changes to AtcEmr/mastraai. Next.js frontend on 3000; long-lived Mastra Node server and Studio on 4111. One codebase, one canonical application database. Use a single backend process for actual tools, session lifecycle and Realtime sideband; Next calls its authenticated routes (proxy or explicit local CORS with origin restriction). Do not duplicate domain state across processes or put long-lived sockets in short-lived serverless handlers.

Browser microphone -> direct WebRTC -> OpenAI Realtime; backend associates provider call with authenticated demo session and opens a server-side control connection. Server installs allowed tool schemas and instructions, receives finalized function calls, calls shared executor, returns structured outputs and triggers continuation according to documented Realtime event semantics. Never execute partial argument deltas. Browser subscribes to scoped application updates (SSE or polling as a first slice), renders captions separately, uses actual playback/connection status. Verify exact SDP/session-auth flow against current docs; no permanent key in browser. Sideband reconnect/timeout/cleanup and response IDs are explicit. No LiveKit, avatar, Redis, Temporal or RAG database in demo.

## Stack
Next.js stable, Node 24 LTS if compatible, TypeScript, @mastra/core 1.89.0 (candidate verified in user's npm output; pin actual mutually compatible packages), Mastra CLI/observability/storage versions selected by peer dependencies, Zod 4, pg/PostgreSQL, Vitest. Use current OpenAI Realtime model ID configured in environment; verify access. Compare full vs mini only after baseline works. Optional PDF via approved template/library. Mastra text agent for Studio testing uses same domain tools; Realtime is voice owner, not second autonomous agent.

## Modules
```
src/app/                     # Next.js UI and dev console
src/components/voice/
src/components/application/
src/mastra/index.ts          # registration, storage, server routes
src/mastra/agents/
src/mastra/tools/
src/mastra/scorers/
src/core/context/
src/core/harness/
src/core/form-engine/
src/core/state/
src/integrations/realtime/
src/integrations/emr/
src/observability/           # traces, metrics, logs; docs/OBSERVABILITY.md
src/core/voice/              # conversation about a saved application: grounding, context, tools
src/core/application/        # commands, view, store and repository interfaces
src/server/applications/     # PostgreSQL repository, sessions, HTTP layer (server only)
src/server/db/               # connection pool, migration runner
db/migrations/               # versioned SQL
forms/ohio-medicaid/          # versioned logical schema, rules, mappings
evaluations/fixtures/
tests/
```

## Data contracts
Application {id, tenantId, actorId, formVersion, version, lifecycle, activePersonId, activeSection}. Member {id, applicationId, relationship, displayName}. Answer {applicationId, personId|null, fieldId, candidate, confirmed, status, source, evidenceRef, updatedAt}. Status: unanswered, proposed, prefilled, confirmed, deferred, declined, needs_clarification, not_applicable. Event {id, appId, turnId, toolCallId, versionBefore/After, kind, timestamp, redactedMetadata}. Unique idempotency key per session/tool call, reject different args on reuse. Transactions enforce optimistic version checks. Branching derived from confirmed state; proposals may preview but cannot commit branch. Preserve previous answers in audit, omit inactive fields from projection. Keep context snapshots synthetic-only and store bounded technical metadata.

## Saved applications (TASK-003C)
```
Browser: components -> ApplicationStore (server-store.ts: fetch, no answers kept, no credentials)
   | same-origin /api/applications..., HttpOnly session cookie
Next.js route handlers -> http.ts (origin, session, Zod, status codes)
   -> ApplicationRepository (postgres-repository.ts)
        -> restoreFormState -> applyCommand (form engine) -> projectApplication
   -> PostgreSQL 17
```
PostgreSQL holds the canonical state. `applications.state` is the whole `FormState` as JSONB; this replaces the per-answer tables sketched under Data contracts. Tables: docs/DATABASE_SETUP.md.

**One command, one transaction:** `BEGIN`; read the application joined with the session's access, `FOR UPDATE`; restore and check the state; look up the command ID (same digest: return the original outcome; different: refuse); refuse if archived; compare revisions; `applyCommand`; write state and revision, the command row and the audit event; `COMMIT`. Any error rolls back all of it. A refused command writes nothing. The view in the response is built from the committed state.

**Repeats and conflicts:** the browser store repeats a request once only when no usable answer arrived, with the same command ID. An outdated command is never repeated: the person sees the latest state and decides. 

**Where it runs:** the repository has no Next.js or Mastra dependency. Route handlers in Next.js use it now. The HTTP API stays in Next.js (reviewer decision); TASK-003D constructs the same repository in the Mastra process; the row lock and revision check make that safe across processes. A restored pending answer is never consent: confirming always needs a new command naming the candidate.

**Other channels:** voice and EMR access, trusted provenance and recovery after unclear failures are defined in [INTEGRATION_CONTRACT.md](INTEGRATION_CONTRACT.md).

### Voice on a saved application (TASK-003D)
```
Microphone -> WebRTC -> OpenAI Realtime -> sideband -> VoiceSessionController   turn taking, input gate, interruption, playback
                                                        | ConversationBackend
                              FirstNameBackend (isolated test)   ApplicationBackend
                                                                   -> ApplicationConversation   what was asked, read back, answered
                                                                        -> steps.ts      current question, from the form engine's plan
                                                                        -> context.ts    instructions and tools for this one reply
                                                                        -> grounding.ts  is the value what the user said? (per type)
                                                                        -> read-back.ts  was the value really said?
                                                                        -> ApplicationPort -> ApplicationRepository -> PostgreSQL
Mastra text agent -> the same ApplicationConversation and tools, on a sandbox application
```
- **The plan decides, the model talks.** The form engine chooses the question and what applies. The model words it and passes what it understood to a tool.
- **The server writes the question** (TASK-003D.1). `prompts.ts` builds the whole sentence: whose answer or which job, the question, the choices. A reply that only speaks gets that one sentence, without the conversation history. The model no longer words it.
- **Every reply is checked.** The transcript of what was really said must contain the read-back or this question, for this person. If not, the question does not count as asked and is requested once more. If that fails too, the page says so and offers "Repeat the question". There is no further automatic try until the user speaks or presses it.
- **Confirmation attempts** (TASK-003D.2). Every complete read-back starts a new numbered attempt for exactly its candidates at that revision. Only what is said after it counts, so one misheard reply cannot spoil the next. After three attempts without a yes or no, the answer stays a candidate and the page offers a button.
- **Grouped confirmation.** `policy.ts` knows four policies; `forms/.../confirmation.ts` lists which answers may share a read-back: the parts of a name, and an amount with its frequency. `currentStep` finishes a started group before anything else. The sentence must be said word for word. `VOICE_CONFIRMATION=immediate` switches it off. Each answer is saved by its own command, and saving stops at the first doubt (INTEGRATION_CONTRACT.md).
- **Parts of an answer.** `structured.ts` collects any multi-part answer; `address.ts` reads addresses. Parts live in memory, for one question of one call. Only the complete address becomes a candidate.
- **Sounds while the assistant speaks** are held back in the browser by `public/speech-gate.js` until they are clearly speech. The audio still goes directly to OpenAI over WebRTC. The filter measures how long a voice lasts. It does not recognize speakers.
- **Screen edits.** A notice from the page makes the voice server read the application. Only if the current question became obsolete does the assistant stop, once, and go on after the edits have settled.
- **"What's the next question?"** and similar requests read the plan again and repeat the current step. They never answer, skip or change anything.
- **Context per reply.** Every `response.create` carries its own instructions (about 2,000 characters) and only the tools that fit. The session itself has neither answers nor tools.
- **Two hearings.** The model's value must agree with a deterministic reading of the accepted transcript. If not, the assistant asks again.
- **Plain replies skip a step.** A bare yes, no, "skip that" or "I don't have one" is handled by the harness with the same evidence rules. That needs one model reply instead of two.
- **Screen and voice share the revision.** The page reloads when the voice session reports a newer revision, and tells the voice session when it saved something. Both are only hints: each side reads PostgreSQL itself.

**Lifecycle:** `draft`, `archived`, and `in_review`, which is reserved and not set by anything yet. No submitted or approved status exists. An application does not depend on a browser or voice session.

**Not production security:** no login, no tenant or role model, no encryption at rest, no rate limiting, no retention policy.

## EMR integration boundary
Existing client code is a separate production system with one instance per tenant and reviewed read-only MCP tools. Preserve this contract on future integration; do not use live endpoint/credentials. Implement `EmrPrefillAdapter.getPrefill(authorizedScope)` returning narrow, typed demographics/coverage candidates, evidence IDs, retrieval time and source. Mock is deterministic; timeout and unavailable states fall back to manual questions. Existing allowlist includes raw MCP `patient_record_get`, `master_data_list_patient_insurance_policies` (Mastra wrapper prefix `emr_`); exact input/output schemas and tenant authorization must be validated against a sandbox tool inventory before any actual call. Only reviewed names + readOnlyHint accepted, no service-token fallback for user-originated calls. Client production model is Vertex AI under BAA; OpenAI synthetic demo does not imply approval to send EMR data there.

References inspected: https://github.com/AtcEmr/mastraai/blob/main/package.json ; /blob/main/AGENTS.md ; /blob/main/src/mastra/mcp/emr-tools.ts ; /blob/main/src/mastra/apps/emr/connection/README.md ; /blob/main/deploy/emr-tools/reviewed-tools.txt . Use client repo as reference only, no copy of proprietary source into fresh repository without authorization.
