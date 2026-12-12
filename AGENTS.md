# Shared engineering contract

- One fresh repository, two development processes (Next.js and Mastra server/Studio). Mastra owns durable voice sideband connections and shared application services. Browser never receives permanent provider keys.
- Domain logic is plain TypeScript; shared Zod-validated tools call a single execution harness. Both text and voice use it. Agent instructions, tools, workflows and scorers are registered in Mastra using verified APIs.
- PostgreSQL is canonical state. All writes are authorized, scoped, transactional, versioned and idempotent. LLM memory is not authoritative. Store candidate/confirmed values separately. Never let speech playback count as confirmation.
- Tool availability in context is advisory; enforce permissions on the server. Use an authenticated actor/application scope, never trust model-provided IDs. Deny cross-scope access, unknown fields, stale updates and replayed conflicting calls. Do not pass arbitrary EMR tools to model.
- Demo defaults to a synthetic-only adapter, no EMR writes, no eligibility determination, no signing/submission. Never synthesize SSNs or dates from age. Sensitive fields use secure manual input or remain uncollected in demo.
- Log metadata only (trace IDs, timings, tool names, status, state version). Synthetic context values may be visible in developer-only inspector; disable raw payload capture for any real data. No raw audio retention. Studio bound locally, not public.
- Unit and integration tests use Vitest. Report observed metrics with method and sample count, not aspirational results. Review audio events separately from Mastra agent-run traces.
