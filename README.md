# Medicaid Voice Navigator (synthetic demo)

Synthetic-data demo only. It does not connect to any EMR, determine eligibility, sign or submit applications. See `docs/` for the spec and `AGENTS.md` for engineering rules.

## Run locally (Node 24, npm)

```bash
npm ci
cp .env.example .env      # then set OPENAI_API_KEY and a local database password (server-side only)
npm run db:up             # PostgreSQL in Docker, see docs/DATABASE_SETUP.md
npm run db:migrate
npm run dev:mastra        # Mastra server + Studio: http://localhost:4111
npm run dev:web           # Next.js app:            http://localhost:3000
```

The manual application is at http://localhost:3000/application and needs the database. The voice page does not.

Both bind to localhost only. Open http://localhost:3000, press **Start conversation** and allow the microphone. Mastra Studio (http://localhost:4111) shows the `medicaid-assistant` agent and the `propose_answers` / `confirm_answers` tools.

### Simulated demo

http://localhost:3000/application/demo plays an example conversation and fills in the real form. No key, database, microphone or cost. It is not a real AI conversation. See [docs/UI.md](docs/UI.md).

## Tests

All of these are **free** and work without an OpenAI key. They can only connect to this computer; a test that tries to reach a provider fails.

```bash
npm test                  # unit tests (same as test:unit)
npm run db:test:up        # once, for the next two
npm run test:integration  # real PostgreSQL, separate test database
npm run test:e2e          # builds the web app and runs it in real Chrome, without voice
npm run test:all          # all three
npm run typecheck && npm run lint
```

On Windows use `npm test`, not `npx vitest` (docs/PROGRESS.md). `npm run test:walkthrough` is `test:e2e` without the build.

Free tests use a mocked provider or none. They do not show how OpenAI really behaves.

### Live tests (cost money)

They call OpenAI and never run by themselves. Each run needs the owner's approval of that run and its amount. Rules: `AGENTS.md`.

```bash
npm run test:paid:plan                              # all live tests with estimated costs; starts nothing
npm run test:paid:plan -- voice-application --only=G
npm run test:paid -- voice-application --only=G --paid --max-usd=N   # only after approval
```

`--max-usd` is an estimate on this computer, not a billing limit. Set that at OpenAI.

| Name | What |
|---|---|
| `bounded-context` | Short calls that check the experimental bounded context. `--only=references` (default), `correction`, `address`, `spelling`, `people`. `test:paid:plan -- bounded-context --rehearse` runs everything but the call |
| `voice-application` | Calls about a saved application. `--only=A,B,...` |
| `voice-telemetry`, `voice-first-name`, `name-cases` | Shorter calls. The first two need both dev servers. `voice-first-name` has `--scenario=main`, `negative`, `greeting-bargein`, `silence`, `noise`, `intro` |
| `caller-clips` | Speech for the synthetic caller |
| `input-robustness`, `name-transcription`, `transcription` | Comparisons of audio and transcription settings |

The caller in these tests is synthetic speech, not a person, and it bypasses the browser's own microphone processing. Reports are saved in `.smoke/`.

## Observability

Mastra Studio shows traces, metrics and logs of the text agents and of voice calls. Local only, without words, answers or names. See [docs/OBSERVABILITY.md](docs/OBSERVABILITY.md).

## Human testing

See [docs/HUMAN_TESTING.md](docs/HUMAN_TESTING.md).
