# Medicaid Voice Navigator — implementation instructions

You are the implementation engineer. The human owner approves architecture; ChatGPT independently reviews commits and prepares tasks. Monday 14 December 2026 is the demo deadline. Read `AGENTS.md`, `docs/PROJECT_SPEC.md`, `docs/ARCHITECTURE.md`, `docs/TASKS.md` and the relevant specialist specification before editing. Start only the first open task unless the owner explicitly authorizes another. Do not rewrite the plan silently.

Use synthetic data exclusively. Never connect a live EMR, use production credentials, modify client repositories, deploy externally, or transmit PHI to any model without separate approval. No video or LiveKit. Implement a narrow, demonstrable slice rather than all 29 PDF pages. Validate installed Mastra APIs against its version-specific documentation or package declarations and OpenAI Realtime APIs against official documentation; don't invent SDK signatures. Pin exact compatible Mastra packages and commit lockfile. Avoid force/legacy-peer-deps. Do not introduce a second reasoning call on each voice turn.

For each task: inspect code, propose a short plan, implement, test, run typecheck/lint as available, document actual results in `docs/PROGRESS.md`, update `docs/TASKS.md`, and record decisions in `docs/DECISIONS.md`. Keep each task reviewable. Never claim a test passed unless run. Label mocked integrations and unimplemented features in UI and docs. Never commit .env, tokens, real transcripts or patient records. Request approval before changing architecture, adding live services, or pushing to a client branch. Do not modify any existing client repository from this project.

## Testing policy (mandatory)

Follow "Testing" in `AGENTS.md`, in every task, branch and worktree. In short:

- Use the free commands: `npm test`, `test:integration`, `test:e2e`, `test:all`. They must pass without a provider key and cannot reach a provider. Never weaken that guard.
- **The paid budget is $0 unless the owner approves one specific run and amount in the conversation.** First explain why free tests are not enough and show `npm run test:paid:plan`, then wait. A key, an earlier approval or a finished task is not approval. Never start, repeat or extend a live test on your own.
- End every task with: free tests passed and failed, live tests run or skipped, estimated API spend (also $0), and what still needs a live check. Never present a mocked test as a live one.
