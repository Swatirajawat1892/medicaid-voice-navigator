# Medicaid Voice Navigator (synthetic demo)

Synthetic-data demo only. It does not connect to any EMR, determine eligibility, sign or submit applications. See `docs/` for the spec and `AGENTS.md` for engineering rules.

## Run locally (Node 24, npm)

```bash
npm ci
cp .env.example .env      # then set OPENAI_API_KEY (server-side only)
npm run dev:mastra        # Mastra server + Studio: http://localhost:4111
npm run dev:web           # Next.js app:            http://localhost:3000
```

Both bind to localhost only. Open http://localhost:3000, choose **Hands-free** or **Push-to-talk** (noisy rooms), press **Start conversation** and allow the microphone. Background sound handling (input gate, noise reduction, VAD tuning) is configured in `.env` (see `.env.example`). Mastra Studio (http://localhost:4111) shows the `medicaid-assistant` agent and the `propose_answers` / `confirm_answers` tools.

## Checks

```bash
npm run lint
npm run typecheck
npm test                  # use npm test (not npx vitest) on Windows; see docs/PROGRESS.md
npm run build:web
```

## Browser voice smoke test (optional, uses OpenAI)

With both dev servers running:

```bash
node --env-file=.env scripts/smoke/generate-clips.mjs        # synthetic TTS clips -> .smoke/clips
node --env-file=.env scripts/smoke/generate-noise-clips.mjs  # synthetic babble/background/noise clips
node --env-file=.env scripts/smoke/voice-smoke.mjs      # drives local Chrome; report -> .smoke/
```

Scenarios: `--scenario=main` (default), `negative`, `greeting-bargein`, `noise`, `letsstart`, `noise-bargein`, `ptt`. The smoke test uses a test-only fake microphone that plays synthetic speech; it is not a human-speech test.

## Transcription evaluation (optional, uses OpenAI)

```bash
node --env-file=.env scripts/eval/transcription-eval.mjs   # report -> .smoke/transcription-eval.json
```

## Input-handling evaluation (optional, uses OpenAI)

```bash
node --env-file=.env scripts/run-vitest.mjs run --config vitest.eval.config.ts   # report -> .smoke/input-gate-eval.json
```

Real Realtime sessions driving the real voice controller on synthetic fixtures (env: `EVAL_REPS`, `EVAL_CONFIGS`, `EVAL_FIXTURES`).

## Human testing

See [docs/HUMAN_TESTING.md](docs/HUMAN_TESTING.md).
