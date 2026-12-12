# Decision log

| Decision | Reason | Status |
|---|---|---|
| Fresh standalone repo | Avoid production coupling and preserve client repo security conventions | Proposed for owner approval |
| One repo, Next + persistent Mastra server/Studio | Reuse same domain services; long-lived realtime sockets | Proposed |
| Direct OpenAI WebRTC | Voice only, simpler path | Agreed direction |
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
