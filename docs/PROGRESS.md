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
- The first `vitest run` failed both suites at collection with `TypeError: Cannot read properties of undefined (reading 'config')`. I bisected it. It did not reproduce: the next run and three further runs with cleared `node_modules/.vite` caches all passed 12/12. Root cause unknown. Recorded rather than hidden; re-check if it recurs on another machine.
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
