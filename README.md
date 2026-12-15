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

**Phase 2: training database + RepCount import**, built and running locally while the server (Phase 1) is pending.

Done:
- Database schema for training (sessions, exercises, sets), runs, meals and body metrics: kg and UTC throughout
- Master exercise list with aliases: [catalog/exercises.toml](catalog/exercises.toml)
- RepCount importer that can be run again without duplicates, plus reports to check the result

- Full RepCount history loaded into the local database; a second import writes nothing (no duplicates), and set counts and total volume match the export for every exercise

Next: spot-check PRs and a few workouts against RepCount (`pos prs`, `pos sessions`). Then Phase 3 (the iPhone logger) once the server is up. See [docs/roadmap.md](docs/roadmap.md).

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
```

Tests: `uv run pytest`. Database tests also run when `POS_TEST_DATABASE_URL` points at a throwaway database (they wipe it).

## License

[AGPL-3.0](LICENSE)
