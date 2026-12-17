# Shared engineering contract

- One fresh repository, two development processes (Next.js and Mastra server/Studio). Mastra owns durable voice sideband connections and shared application services. Browser never receives permanent provider keys.
- Domain logic is plain TypeScript; shared Zod-validated tools call a single execution harness. Both text and voice use it. Agent instructions, tools, workflows and scorers are registered in Mastra using verified APIs.
- PostgreSQL is canonical state. All writes are authorized, scoped, transactional, versioned and idempotent. LLM memory is not authoritative. Store candidate/confirmed values separately. Never let speech playback count as confirmation.
- Tool availability in context is advisory; enforce permissions on the server. Use an authenticated actor/application scope, never trust model-provided IDs. Deny cross-scope access, unknown fields, stale updates and replayed conflicting calls. Do not pass arbitrary EMR tools to model.
- Demo defaults to a synthetic-only adapter, no EMR writes, no eligibility determination, no signing/submission. Never synthesize SSNs or dates from age. Sensitive fields use secure manual input or remain uncollected in demo.
- Log metadata only (trace IDs, timings, tool names, status, state version). Synthetic context values may be visible in developer-only inspector; disable raw payload capture for any real data. No raw audio retention. Studio bound locally, not public.
- Unit and integration tests use Vitest. Report observed metrics with method and sample count, not aspirational results. Review audio events separately from Mastra agent-run traces.

## Testing (mandatory, for every agent, task, branch and worktree)

**The default paid budget is $0.** Free tests are the default. Live tests are an exception that the owner approves each time.

| Command | What | Cost |
|---|---|---|
| `npm test`, `npm run test:unit` | Unit, form engine, context, harness, mocked Realtime, replay, observability, cost and safety tests | Free |
| `npm run test:integration` | PostgreSQL | Free |
| `npm run test:e2e` | Browser walkthroughs, no provider | Free |
| `npm run test:all` | All of the above | Free |
| `npm run test:bounded` | Unit and PostgreSQL tests again with `VOICE_CONTEXT=bounded` | Free |
| `npm run test:paid:plan` | Shows live scenarios and estimated costs, starts nothing | Free |
| `npm run test:paid -- <name> --paid --max-usd=N` | One live test | **Paid, needs approval** |

**Free tests**
- They work without any provider key. Keys are emptied, and connections are possible to this computer only. An attempt to reach anything else fails the run. Do not weaken or bypass this guard (`scripts/testing/provider-guard.mjs`); use a mock.
- Importing `scripts/testing/no-paid-providers.mjs` switches the guard on. Nothing that a live test uses may import it, or an approved run loses its key and network. The helpers in `provider-guard.mjs` are safe to import.
- New tests belong to one of the free commands. Typecheck, lint, builds and completion checks never use a provider.
- **Never claim that a mocked test shows how the provider behaves.**

**Live tests**
- Before each run, tell the owner: why free tests are not enough, which scenarios, and the estimated maximum. Set limits for calls, minutes, repetitions and dollars. Then **wait for explicit approval**.
- Approval covers that one run and amount. A key in `.env`, an earlier approval, a finished implementation, or a request to "test everything" is **not** approval.
- N is never higher than approved. Choose the smallest scenario that answers the question, and reuse recorded speech.
- At a limit, stop and report. Do not raise it, and do not repeat a paid failure without new approval.
- A new script that can reach a provider calls `openPaidRun` (`src/cost/budget.ts`) before anything else, and is listed in `scripts/testing/paid.mjs`.
- Local limits are estimates, never a billing cap. Use separate provider projects or keys for development, evaluation and production.

**CI:** checks on pushes and pull requests are free. A workflow with live tests or a provider key may have `workflow_dispatch` as its only trigger, and needs the same approval.

**Report after every task:** free tests passed and failed; live tests run or skipped; estimated API spend, also when it is $0; behaviour that still needs a live check. Skipped live tests are never a failure of the free suite.

## Cost (TASK-COST-001)

- Cost is designed and reviewed like context, harness, observability and evaluation: measure it before and after a change (`npm run cost:report`), and never report an unknown amount as zero. Keep caller speech, assistant, transcription, evaluation and human sessions apart.
- Cost never justifies weaker confirmation, grounding or safety. See `docs/COST_ENGINEERING.md`.
