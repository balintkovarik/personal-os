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

**Phase 2 done; Phase 3 (training log web app) in progress**, built locally while the server for Phase 1 is pending.

- Phase 2: training database, exercise list and a re-runnable RepCount importer; full history loaded and checked against RepCount
- Phase 3, step 1–2 done: installable web app (PWA) in [web/](web/) with a token-based design system (light and dark mode) and workout logging that works offline on the device: log, workout screen, exercise picker, number keypad, set types, copy sets, rest timer, import/export

Next: routines, then exercise history, charts and records. Server sync and login come with Phase 1. See [docs/roadmap.md](docs/roadmap.md).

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
```

Web app (needs Node):

```sh
cd web
npm install
npm run dev                       # http://localhost:5173; Profile > Import data to load exports/training.json
npm test                          # design-token lint + unit tests
npx playwright install chromium && npm run e2e   # browser tests and light/dark screenshots in web/screenshots/
```

Tests: `uv run pytest`. Database tests also run when `POS_TEST_DATABASE_URL` points at a throwaway database (they wipe it).

## License

[AGPL-3.0](LICENSE)
