# Shared engineering contract

- One fresh repository, two development processes (Next.js and Mastra server/Studio). Mastra owns durable voice sideband connections and shared application services. Browser never receives permanent provider keys.
- Domain logic is plain TypeScript; shared Zod-validated tools call a single execution harness. Both text and voice use it. Agent instructions, tools, workflows and scorers are registered in Mastra using verified APIs.
- PostgreSQL is canonical state. All writes are authorized, scoped, transactional, versioned and idempotent. LLM memory is not authoritative. Store candidate/confirmed values separately. Never let speech playback count as confirmation.
- Tool availability in context is advisory; enforce permissions on the server. Use an authenticated actor/application scope, never trust model-provided IDs. Deny cross-scope access, unknown fields, stale updates and replayed conflicting calls. Do not pass arbitrary EMR tools to model.
- Demo defaults to a synthetic-only adapter, no EMR writes, no eligibility determination, no signing/submission. Never synthesize SSNs or dates from age. Sensitive fields use secure manual input or remain uncollected in demo.
- Log metadata only (trace IDs, timings, tool names, status, state version). Synthetic context values may be visible in developer-only inspector; disable raw payload capture for any real data. No raw audio retention. Studio bound locally, not public.
- Unit and integration tests use Vitest. Report observed metrics with method and sample count, not aspirational results. Review audio events separately from Mastra agent-run traces.

## Cost of testing (TASK-COST-001)

- Default to free checks: unit tests, PostgreSQL tests, mocked Realtime events, replayed synthetic events, harness and context tests, browser walkthroughs without provider calls, type check, lint, builds. Call them what they are: **a mocked test is never a live provider test**.
- Never run paid tests automatically, and never a full live suite after a code change. First show the scenarios and the estimated maximum (run the script without flags: it prints both and starts nothing), then **wait for the owner's approval of that run and amount**. An earlier approval does not cover a new run.
- Only then add `--paid --max-usd=N`, with N no higher than approved. Run the smallest scenario that answers the question, and reuse recorded speech.
- When a limit is reached, stop and report. Do not raise limits, and do not repeat a paid failure without new approval.
- A new script that can reach a provider must call `openPaidRun` (`src/cost/budget.ts`) before anything else. A test checks this.
- Local limits are estimates. Never present them as a billing cap. Report estimated spend, also when it is $0, and keep caller speech, assistant, transcription, evaluation and human sessions apart.
- Use separate provider projects or keys for development, evaluation and production.
- Cost is designed and reviewed like context, harness, observability and evaluation: measure it before and after a change (`npm run cost:report`), and never report an unknown amount as zero. Cost never justifies weaker confirmation, grounding or safety. See `docs/COST_ENGINEERING.md`.
