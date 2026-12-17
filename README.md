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

## Checks

```bash
npm run lint
npm run typecheck
npm test                  # use npm test (not npx vitest) on Windows; see docs/PROGRESS.md
npm run build:web
npm run db:test:up && npm run test:integration   # real PostgreSQL, separate test database
npm run test:walkthrough                         # real Chrome, after build:web
```

## Browser voice smoke test (optional, uses OpenAI)

With both dev servers running:

```bash
node --env-file=.env scripts/smoke/generate-clips.mjs   # synthetic TTS clips -> .smoke/clips
node --env-file=.env scripts/smoke/voice-smoke.mjs      # PAID: shows its cost and stops without --paid --max-usd=N (docs/COST_ENGINEERING.md)
```

Scenarios: `--scenario=main` (default), `negative`, `greeting-bargein`, and (TASK-002.2) `silence`, `noise` (reversed-speech babble, clicks + hum, TTS toddler babble) and `intro` ("Great. Now let's start." / "I'm ready." must not produce a name). The smoke test uses a test-only fake microphone that plays synthetic speech and generated noise; it is not a human-speech test, and it bypasses the browser's own mic processing (AGC, noise suppression).

## Input robustness evaluation (optional, uses OpenAI)

```bash
node --env-file=.env scripts/eval/input-robustness-eval.mjs --reps=2   # -> .smoke/input-robustness-eval.json
```

Compares transcription configs A–D (+ the owner's effective config) and one-factor-at-a-time audio settings on synthetic speech and noise-only fixtures.

## Transcription evaluation (optional, uses OpenAI)

```bash
node --env-file=.env scripts/eval/transcription-eval.mjs   # report -> .smoke/transcription-eval.json
```

## Observability

Mastra Studio shows traces, metrics and logs of the text agents and of voice calls. Local only, without words, answers or names. See [docs/OBSERVABILITY.md](docs/OBSERVABILITY.md).

## Human testing

See [docs/HUMAN_TESTING.md](docs/HUMAN_TESTING.md).
