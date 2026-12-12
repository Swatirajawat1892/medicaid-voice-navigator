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
src/observability/
forms/ohio-medicaid/          # versioned logical schema, rules, mappings
evaluations/fixtures/
tests/
```

## Data contracts
Application {id, tenantId, actorId, formVersion, version, lifecycle, activePersonId, activeSection}. Member {id, applicationId, relationship, displayName}. Answer {applicationId, personId|null, fieldId, candidate, confirmed, status, source, evidenceRef, updatedAt}. Status: unanswered, proposed, prefilled, confirmed, deferred, declined, needs_clarification, not_applicable. Event {id, appId, turnId, toolCallId, versionBefore/After, kind, timestamp, redactedMetadata}. Unique idempotency key per session/tool call, reject different args on reuse. Transactions enforce optimistic version checks. Branching derived from confirmed state; proposals may preview but cannot commit branch. Preserve previous answers in audit, omit inactive fields from projection. Keep context snapshots synthetic-only and store bounded technical metadata.

## EMR integration boundary
Existing client code is a separate production system with one instance per tenant and reviewed read-only MCP tools. Preserve this contract on future integration; do not use live endpoint/credentials. Implement `EmrPrefillAdapter.getPrefill(authorizedScope)` returning narrow, typed demographics/coverage candidates, evidence IDs, retrieval time and source. Mock is deterministic; timeout and unavailable states fall back to manual questions. Existing allowlist includes raw MCP `patient_record_get`, `master_data_list_patient_insurance_policies` (Mastra wrapper prefix `emr_`); exact input/output schemas and tenant authorization must be validated against a sandbox tool inventory before any actual call. Only reviewed names + readOnlyHint accepted, no service-token fallback for user-originated calls. Client production model is Vertex AI under BAA; OpenAI synthetic demo does not imply approval to send EMR data there.

References inspected: https://github.com/AtcEmr/mastraai/blob/main/package.json ; /blob/main/AGENTS.md ; /blob/main/src/mastra/mcp/emr-tools.ts ; /blob/main/src/mastra/apps/emr/connection/README.md ; /blob/main/deploy/emr-tools/reviewed-tools.txt . Use client repo as reference only, no copy of proprietary source into fresh repository without authorization.
