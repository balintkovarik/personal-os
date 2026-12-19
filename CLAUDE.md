# personal-os

Self-hosted personal OS. Roadmap and phases: docs/roadmap.md.

## Principles

- This repo is public. Personal data, secrets and server access never go in. Check before every commit.
- Personal data stays separate from all company systems (Kovarik Enterprises repos, Notion, tools).
- The user owns the data: open formats, a full export is always possible.
- Store everything in kg and UTC.
- Secure defaults: login required, database never exposed to the internet; only app and MCP endpoints are public.
- Backups are tested, not assumed.
- One phase at a time; a phase starts only when the previous one's "done when" is true.
- Logging must stay fast. If adding data becomes a chore, simplify before adding features.
- Skills describe how to coach and analyse; they read numbers from the database at run time, never hard-code them.

## Web app (web/)

- English UI text.
- Design tokens live only in web/src/styles/tokens.css. Components use semantic tokens (--color-*, --space-*, --radius-*, --text-*), never raw colours, sizes or fonts; `npm run lint:tokens` enforces this. The accent colour comes from the single token --brand-accent.
- Light and dark mode: each semantic colour is defined once with light-dark().
- All reads and writes go through web/src/data/repo.ts, so server sync can be added in one place.
- Tests and screenshots use demo data only, never real exports.

## Server and sync

- `pos serve` (src/personal_os/api/) serves the built web app and `/api`. Login is a session cookie; mutating calls must be JSON from the same origin.
- The web app is offline-first: Dexie holds a full copy, every write in repo.ts queues a `pending` record, and data/sync.ts pushes and pulls through `POST /api/sync`. The server decides conflicts by `updatedAt` (last write wins), and deletions are tombstones.
- Run plans (`runPlan`) and run results (`run`) sync like workouts: same handler, `updatedAt` last write wins, tombstones; plans are documents (like routines), runs extend the `runs` table (migration 0005). Run files (FIT/GPX/TCX) are parsed on the server (`POST /api/runs/parse`, JSON with base64, 5 MB cap, defusedxml) and only the summary and laps are kept: never store GPS coordinates or tracks. Details: docs/running.md.
- Records coming from the RepCount import get ids like `db-<n>`. The importer skips workouts edited in the app.
- MCP write tools (src/personal_os/writes.py) store records through `store.apply_change` under the same advisory lock (4242) as `/api/sync`; never add a parallel storage path. They need the `training:write` scope (granted by the user on the consent page; old connections stay read-only), validate everything first and write all-or-nothing, support `dry_run`, and never touch RepCount-imported workouts (`db-<n>`, source <> app).
- Schema changes are new files in db/migrations/; never edit an applied one.
- MCP server (src/personal_os/api/mcp.py, oauth.py; docs/mcp.md): read-only tools at `/mcp`, on only when `POS_PUBLIC_URL` is set. OAuth 2.1 (PKCE, dynamic registration) runs on the same user accounts; tokens live hashed in Postgres. Tool queries go through src/personal_os/queries.py (parameterised, no client SQL). Write tools only after reads proved reliable; every new tool is read-only unless the roadmap says otherwise.
- Deployment: Dockerfile + compose `server` profile + Caddy; steps in docs/deploy.md.

## Session habits

- Start from the current phase in docs/roadmap.md; propose a short plan before building.
- Spell out what the user must do by hand (accounts, payments, DNS, secrets).
- End by committing and updating the README's Status with what changed and what's next.
