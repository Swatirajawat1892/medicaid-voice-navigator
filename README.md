# Medicaid Voice Navigator (synthetic demo)

Synthetic-data demo only. It does not connect to any EMR, determine eligibility, sign or submit applications. See `docs/` for the spec and `AGENTS.md` for engineering rules.

## Run locally (Node 24, npm)

```bash
npm ci
cp .env.example .env      # optional; defaults are safe
npm run dev:mastra        # Mastra server + Studio: http://localhost:4111
npm run dev:web           # Next.js app:            http://localhost:3000
```

Both bind to localhost only.

## Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build:web
```
