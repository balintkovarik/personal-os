# personal-os

A self-hosted personal operating system, starting with training data (lifting, running, food, body metrics) and exposed to Claude through a personal MCP server.

> **Personal project, provided as-is.** It's built for one person's use. Feel free to read, fork and learn from it, but there's no support, no stability promise and no roadmap commitments.

## What lives here

- Code, database schema, importers and the MCP server
- Skills (including the coach), which describe *how* to coach and analyse and read the actual numbers from the database at run time

## What never lives here

- Personal data: exports, database dumps, backups, uploads
- Secrets: `.env`, keys, tokens
- Server access details

`.gitignore` blocks these, and GitHub secret scanning with push protection is turned on.

## Status

**Phases 0, 2 and 3 done; Phase 4 live (read and write MCP over HTTPS); Phase 1 open items: private admin access (Tailscale), a tested restore. Next: real questions through Claude, then Phase 5 sources.**

- Phase 2: training database, exercise list and a re-runnable RepCount importer; full history loaded and checked against RepCount
- Phase 3: installable web app (PWA) in [web/](web/) covering RepCount's features:
  - logging: set types (warm-up, drop, failure), RPE, notes, supersets, rest timer with sound, vibration and notification, kg or lb;
  - routines: targets from the last time or by routine; start, repeat and save-as-routine;
  - insights: exercise history with PR stars, charts (e1RM, weight, volume, reps and more, with trend line), records and best weight per rep count; statistics (streak, workouts, volume, bodyweight, volume by category);
  - library: exercise and category editing, exercise types (weight, bodyweight ±, reps, time, distance), single leg/arm, variants, transfer and merge;
  - tools and data: calculators (1RM, plates, warm-up), calendar, CSV and JSON export, import.
- Server: FastAPI app (`pos serve`) that serves the web app and a sync API, with login (scrypt, HttpOnly session cookie, rate limiting, CSRF and CSP headers). The app is offline-first: it keeps a full copy on the device and syncs changes both ways (last write wins). The local database is migrated (schema 0002), and the importer leaves workouts edited in the app alone.
- Phase 4 (in progress): MCP server at `/mcp` inside the same app, with OAuth 2.1 login for claude.ai custom connectors (8 read tools: workouts, exercises, history and progress, records, weekly/monthly summaries, routines). New on branch `feat/mcp-write`: write tools (`create_workouts`, `create_routines`, `update_*`, `delete_*`, `create_exercise`) behind a separate `training:write` scope that you approve on the sign-in page; dry run first, all-or-nothing, idempotent keys, stored through the same path as app sync; RepCount-imported workouts stay protected. Existing connections stay read-only until you reconnect. Tested end to end with the official SDK client; the real claude.ai connector is still to be tried. See [docs/mcp.md](docs/mcp.md).
- Running (Phase 5, part A, branch `feat/run-plans`): detailed run plans (steps, repeat blocks, pace / heart-rate / RPE / max-effort targets) next to the strength routines; run results from a FIT, GPX or TCX file (parsed on the server; only the summary and laps are kept, never the route) or typed by hand; the run is matched to the plan for its day; plan vs actual per run and per step; calendar, Log card for today's run, heart-rate settings; 9 new MCP tools. Migration 0005. Not built: automatic Strava/Garmin sync, sending plans to a watch. See [docs/running.md](docs/running.md).
- Deployment: Dockerfile, compose `server` profile with Caddy (HTTPS), encrypted nightly backups with a restore test. See [docs/deploy.md](docs/deploy.md).

Next for running: try real exports from your watch app (only synthetic files are tested), then pick the automatic source. Next overall: buy the VPS and follow [docs/deploy.md](docs/deploy.md); set `POS_PUBLIC_URL` and add the connector in claude.ai ([docs/mcp.md](docs/mcp.md)), then test with real questions; review and merge `feat/mcp-write`, reconnect the connector with write access and upload your existing workouts. Then two weeks of logging in both apps (Phase 3 trial). Open decisions: [docs/dontesek.md](docs/dontesek.md). See [docs/roadmap.md](docs/roadmap.md).

## Local setup

Needs [uv](https://docs.astral.sh/uv/) and a Docker runtime (e.g. OrbStack).

```sh
cp .env.example .env              # set a password in POSTGRES_PASSWORD and DATABASE_URL
docker compose up -d db           # Postgres, reachable from this machine only
uv run pos migrate                # create tables, sync the exercise list

uv run pos import repcount path/to/export.csv --dry-run   # check without writing
uv run pos import repcount path/to/export.csv             # safe to run again
uv run pos prs                    # all-time heaviest set and best e1RM per exercise
uv run pos sessions -n 3          # random workouts, set by set, to compare with the app
uv run pos sessions --date 2025-11-10
uv run pos review                 # sets flagged as suspicious (kept out of PRs)
uv run pos export --out exports/training.json   # JSON for the web app (git-ignored folder)
uv run pos user <name>            # create a login for the web app (asks for a password)
uv run pos connections            # apps connected through the MCP server; `pos revoke <id>` ends one
uv run pos serve                  # API + built web app on http://127.0.0.1:8000 (build web/ first)
```

Plain-HTTP local use needs `POS_COOKIE_SECURE=0 uv run pos serve`, otherwise the browser drops the login cookie.

Web app (needs Node):

```sh
cd web
npm install
npm run dev                       # http://localhost:5173; talks to `pos serve` on :8000 if it runs, else works on its own
npm test                          # design-token lint + unit tests
npx playwright install chromium && npm run e2e   # browser tests and light/dark screenshots in web/screenshots/
POS_TEST_DATABASE_URL=... npm run e2e:server      # app + real API on a throwaway database (wipes it)
```

Tests: `uv run pytest`. Database tests also run when `POS_TEST_DATABASE_URL` points at a throwaway database (they wipe it).

## License

[AGPL-3.0](LICENSE)
