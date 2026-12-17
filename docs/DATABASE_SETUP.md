# Database setup (local development)

PostgreSQL 17 runs in Docker. You do not need to install PostgreSQL. Next.js and Mastra keep running natively with `npm run dev:web` and `npm run dev:mastra`.

**Synthetic data only.** The app refuses any database that is not on this computer. This is a demo setup, not a production or HIPAA-compliant one.

## First time

You need Node 24 and Docker with Compose v2 (Docker Desktop on Windows and macOS, Docker Engine on Linux).

1. Install packages: `npm ci`
2. If you have no `.env` yet, copy `.env.example` to `.env`. Otherwise copy only its PostgreSQL section into your `.env`.
3. In `.env`, replace `choose-a-local-password` in **all three** places with the same password. Letters and digits only avoids escaping in the URLs.
4. Start the database, create the tables and start the app:

```
npm run db:up
npm run db:migrate
npm run dev:web
```

Open http://localhost:3000/application. Run `npm run db:migrate` again after pulling a change that adds a file to `db/migrations`.

## Commands

| Command | What it does |
|---|---|
| `npm run db:up` | Starts the development database on `localhost:5433` and waits until it is ready |
| `npm run db:down` | Stops it. **Keeps all data** |
| `npm run db:status` | Containers, applied migrations, number of applications |
| `npm run db:logs` | Follows the database log (Ctrl+C to leave) |
| `npm run db:migrate` | Applies new migrations |
| `npm run db:seed` | Saves the invented example family and an empty application, in a session of their own |
| `npm run db:test:up` / `db:test:down` | Starts / stops the separate test database on `localhost:5434` |
| `npm run test:integration` | PostgreSQL tests. Needs `db:test:up` |
| `npm run test:e2e` | Builds the web app and runs the browser walkthroughs on the test database. Needs `db:test:up` and Chrome. `test:walkthrough`: without the build |

For an example family in your own browser, use **Start with the example family** on the page. `db:seed` creates a separate session and prints how to open it.

### Deleting all development data

This cannot be undone. Without the confirmation it deletes nothing and prints the exact command:

```
npm run db:reset -- --delete-all-data-in=navigator_dev
```

It empties the database in `DATABASE_URL` and recreates the tables.

## Two separate databases

| | Development | Test |
|---|---|---|
| Setting | `DATABASE_URL` | `TEST_DATABASE_URL` |
| Port (localhost only) | 5433 | 5434 |
| Data | Docker volume `medicaid-voice-navigator_db-data`, survives restarts | In memory, gone when it stops |

Integration tests delete everything in their database. They only run if `TEST_DATABASE_URL` is set, is on this computer, has a name ending in `_test`, and is not the same database as `DATABASE_URL`. They never fall back to `DATABASE_URL`.

## Using a PostgreSQL you already have

Create two databases (the second name must end in `_test`) and a user that owns them:

```sql
CREATE ROLE navigator LOGIN PASSWORD 'choose-a-local-password';
CREATE DATABASE navigator_dev OWNER navigator;
CREATE DATABASE navigator_test OWNER navigator;
```

Set both URLs in `.env` with your port (usually 5432) and run `npm run db:migrate`. Skip `db:up`. This path uses the same URLs and scripts, but only the Docker setup was tested.

## Tables

| Table | Purpose |
|---|---|
| `applications` | One row per application. `state` (JSONB) is the whole `FormState` and the only source of answers. Constraints refuse a `revision`, form or version that differs from the one inside `state` |
| `demo_sessions` | Browser sessions: a hash of the random cookie value and an expiry of 30 days |
| `application_access` | Which session may use which application |
| `application_commands` | One row per applied command: its ID, a digest and the outcome. Makes repeats harmless |
| `voice_bindings` | Permission for one voice session to use one application. Not used by the voice runtime yet |
| `application_events` | Audit trail: what kind of change, where and which session. Never the answer |
| `schema_migrations` | Applied migrations with checksums |

Migrations are numbered SQL files in `db/migrations`. Never edit one that has been applied: add a new one. The migration command refuses changed files.

## Troubleshooting

- **"The database does not answer"**: run `npm run db:up`, and check that Docker is running.
- **"The database refused the password"**: PostgreSQL uses `POSTGRES_PASSWORD` only when its volume is first created. Put the old password back. If you don't need the data, `docker compose down db --volumes` **permanently deletes the development database**; then run `db:up` and `db:migrate`.
- **"The database has no tables yet"**: run `npm run db:migrate`.
- **The page says its address isn't accepted**: open http://localhost:3000, or add the address you use to `APP_ORIGINS` in `.env` and restart.
- **Port 5433 or 5434 is in use**: stop the other program, or change the port in both `compose.yaml` and `.env`.
- **The page says saved applications can't be reached**: the server log has a line with a code such as `DATABASE_UNAVAILABLE` or `DATABASE_NOT_READY`. The app never switches to temporary storage by itself.
