# MCP server: ask Claude about your training, and let it log it

`pos serve` also runs a remote [MCP](https://modelcontextprotocol.io) server at `https://<your domain>/mcp`. Add it to claude.ai as a custom connector, and Claude (web, desktop and the mobile app) can answer questions about your workouts, lifts and records from your own database. With **write access** (your choice when you connect) it can also create, change and delete workouts and routines, for example to upload your existing training from notes or a spreadsheet. Read-only is the default for connections made before write access existed.

It runs inside the existing app: no extra service, no extra port. Caddy needs no change (see "Proxy" below).

## Turn it on

1. Deploy the app with HTTPS first ([deploy.md](deploy.md)). Claude's servers must reach the address, so it has to be public and have a valid certificate.
2. **(by hand)** In the server's `.env`, set the public address, with no trailing slash:

   ```
   POS_PUBLIC_URL=https://train.example.com
   ```

   It must be exactly the address people (and Claude) use: it is the OAuth issuer and the audience checked on every request. Empty means the MCP server and all OAuth endpoints are off (the default).
3. Apply the new database tables and restart:

   ```sh
   docker compose --profile server run --rm app pos migrate     # migration 0003 (OAuth tables)
   docker compose --profile server up -d --build
   ```

4. Check: `curl -i -X POST https://<domain>/mcp -H 'content-type: application/json' -d '{}'` must answer `401` with a `WWW-Authenticate: Bearer ... resource_metadata=...` header, and `https://<domain>/.well-known/oauth-authorization-server` must return JSON.

## Add the connector in claude.ai

**(by hand)** In claude.ai: Settings, Connectors, Add custom connector.

- Name: anything, e.g. "Training".
- URL: `https://<your domain>/mcp`.
- Leave the advanced OAuth fields empty: the app registers itself.

Claude then opens a sign-in page on your domain. It names the app asking for access and says what it may do. If Claude asks for write access the page says so plainly (it can "create, change and delete your workouts and routines" and add exercises) and offers two buttons: "Sign in, read and write" or "Sign in, read only". Enter your personal-os username and password (the same as for the web app) and press the one you want. Afterwards the connector should be available in claude.ai on the web and in the mobile app too (connectors are tied to your account; check the mobile app after adding it). In a chat, enable the connector from the tools menu and ask, for example:

- "How has my squat moved in the last 6 months?"
- "What did I train last week, and how much volume per muscle group?"
- "Show my personal records for the bench press."

Plans and availability of custom connectors depend on your Claude plan; if "Add custom connector" is missing, check Anthropic's current documentation for your plan.

## Write access

The connection has one of two scopes, chosen by you on the sign-in page: `training:read` (the 8 read tools) or `training:read training:write` (plus the write tools below). A read-only connection that calls a write tool gets a clear refusal telling it to ask you to reconnect.

**Existing connections stay read-only.** To turn writing on, remove the connector in claude.ai, add it again, and press "Sign in, read and write". (Optionally run `pos connections` first: it shows `read-only` or `read+write` for each connection; `pos revoke <id>` ends the old one.) A token refresh never widens access, only a new approval does.

### Upload workflow (what Claude is told to do)

1. Claude parses your notes, spreadsheet or message (it converts pounds to kg and local times to UTC).
2. It calls `create_workouts` with `dry_run: true` and shows you the summary: each workout's date, the exercise names as they were resolved, set counts and volume, plus anything it skipped as a duplicate.
3. If a name is unknown or ambiguous it stops and asks you. Only if you want a new exercise does it call `create_exercise`.
4. After you agree it repeats the call with `dry_run: false`. The records reach the web app at its next sync, indistinguishable from ones logged there.

Example prompts:

- "Here are my last 3 workouts from my notes: ... Upload them. Show me a summary first."
- "Turn this spreadsheet of my 5/3/1 program into routines."
- "Change the squat sets in my workout from 2 March to 3x5 at 105 kg."
- "Delete the duplicate workout from 4 March." (Claude must ask you first and passes `confirm: true`.)

### How writes behave

- **All or nothing.** Every item is validated first; one bad item rejects the whole call with a per-item error and nothing is written. A real write is one database transaction.
- **Same path as the app.** Records are stored through the same code as `POST /api/sync` (source `app`, fresh `updatedAt`, new change number, tombstones for deletions) and hold the same advisory lock, so a write waits for a sync in progress and the web app gets it at its next pull by cursor. Nothing is stored in a separate format.
- **No duplicates.** Send a `key` per workout or routine: the id becomes `mcp-<hash of key>`, so re-sending the same batch creates nothing new. Without a key, a workout with the same start time and exactly the same sets as an existing one is skipped (and reported) unless `allow_duplicate: true`. A key used by a workout you deleted is refused.
- **Exercise names are never guessed.** They are matched against names, ids and aliases ignoring case, accents and punctuation (exact, then same words in another order or singular/plural, then a near-identical spelling). The dry run shows `match: exact` or `close` for each. Unknown or ambiguous names come back as an error with candidates.
- **RepCount history is protected.** `update_workout` and `delete_workout` refuse workouts from the RepCount import (ids `db-<n>`). The web app does let you edit those, but Claude working from a chat is a worse place to lose imported history, so edit or delete them in the app. Workouts created in the app or through this connector, and all routines, can be changed.
- **Limits.** 25 workouts or routines per call, at most 40 exercises and 60 sets per exercise, reps up to 1000, weights up to 1000 kg, RPE 1-10, dates between 2000-01-01 and tomorrow, a workout at most 24 hours. A workout needs `ended_at` or `duration_minutes` (without an end the app shows it as in progress).
- **Routines hold no rep or weight targets** in the app (it prefills from your latest workout), so a routine carries exercises, planned sets, warm-up sets, notes and the "latest / by routine" mode. Claude puts targets such as "5x5 at 80 kg" in the exercise note.
- **Rate limits.** Write calls count against the 60 calls per minute limit and also have their own limit of 10 write calls per minute per connection.

## Running tools

Run plans (planned runs with steps) and runs (recorded results) are separate from strength workouts. Paces are seconds per km, distances metres, durations seconds; plan dates are local calendar dates, run times UTC. No GPS route is stored, so Claude never sees one. How it works and what the app does: [running.md](running.md).

| Tool | Scope | What it does |
|---|---|---|
| `list_run_plans` | read | Plans by date (filters `since`, `until`, `kind`, `templates_only`), steps in plain words, planned totals, completing run |
| `get_run_plan` | read | One plan in full |
| `list_runs` | read | Recorded runs, newest first (filters: dates, `plan_id`, `unplanned_only`) |
| `get_run` | read | One run with laps and, if attached, the plan-vs-actual comparison; for an unplanned run, the plan that fits |
| `create_run_plans` | write | 1-25 plans per call, `dry_run`, `key` for idempotency, `allow_duplicate` |
| `update_run_plan` | write | Replace a plan with a complete new version (`dry_run`) |
| `delete_run_plan` | write | Needs `confirm: true`; runs attached to it become unplanned |
| `attach_run_to_plan` / `detach_run_from_plan` | write | Link or unlink a run; an existing link is never replaced without `replace_existing: true`, a plan already done needs `allow_completed: true` |

Limits: pace 2:00-20:00 per km, 1 m to 100 km or 1 s to 24 h per step, repeat 2-50 (one level, 12 steps per block), 30 top-level items, 400 steps once repeats are written out, 25 plans per call. Plans made here are stored through the same code as the app's sync and look identical.

Example prompts:

- "Plan me a 4 week half-marathon build with one interval, one threshold, one long and two easy runs a week, starting Monday 2 March. Look at my recent runs first, and show me a summary before saving."
- "Add a 6 x 400 m session for Tuesday at 4:20/km with 90 s jog recoveries, 15 min warm-up and 10 min cool-down."
- "How did Tuesday's intervals go compared to the plan?"
- "Attach my run from this morning to the right plan." (Claude uses the suggestion from `get_run` and asks if it is unclear.)

## Revoke access

On the server (or anywhere with `DATABASE_URL` set):

```sh
docker compose --profile server exec app pos connections      # list: id, app, user, read-only or read+write, last used
docker compose --profile server exec app pos revoke 3         # end one connection
docker compose --profile server exec app pos revoke --all     # end all of them
```

Tokens stop working immediately. Also:

- Setting a new password (`pos user <name>`) ends every connection, like it signs out every browser.
- Removing the connector in claude.ai only forgets it on Claude's side; use `pos revoke` to invalidate the tokens on the server.
- To switch the whole thing off, empty `POS_PUBLIC_URL` and restart.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `POS_PUBLIC_URL` | empty (off) | Public https address of the app, no trailing slash |
| `POS_MCP_EXTRA_REDIRECTS` | empty | Extra OAuth callback origins, comma-separated, e.g. `http://localhost` to try [MCP Inspector](https://github.com/modelcontextprotocol/inspector) (any port on localhost). Only `claude.ai` and `claude.com` over HTTPS are accepted without this. Do not set it in production |

## Tools

Weights are in kg, timestamps in UTC (ISO 8601). A "working set" is a set that is not a warm-up and not flagged for review; records, volume and estimated 1RM (Epley: weight x (1 + reps / 30), sets of 1-10 reps) only count those. Lists are paged with `limit` and `offset`; limits are capped (at most 100 items). Dates are ISO (`2026-03-01`, or `2026-03-01T08:00:00Z`; no zone means UTC; an end date covers the whole day).

| Tool | What it returns |
|---|---|
| `list_workouts` | Workouts newest first with date, duration, bodyweight, exercise names, working sets, reps and volume. Filters: `since`, `until`, `exercise`. |
| `get_workout` | One workout in full: exercises in order, every set with type, kg, reps, RPE and notes. |
| `list_exercises` | Exercises with category, type, base lift for variants, working sets logged and last performed. Filters: `query`, `category`. |
| `get_exercise_history` | Session-by-session sets of one exercise (id or name), with per-session volume and best e1RM. |
| `get_exercise_progress` | Trend of one exercise per session, UTC week or month: best e1RM, heaviest weight, volume, sets, reps. |
| `get_personal_records` | Heaviest working set and best e1RM per exercise. |
| `get_training_summary` | Weekly or monthly totals: workouts, training days, minutes, sets, reps, volume, exercises and sets per muscle group. |
| `list_routines` | Saved routines with their planned exercises. |

Write tools (need write access; `dry_run: true` previews without writing; `confirm: true` is required to delete):

| Tool | What it does |
|---|---|
| `create_workouts` | Create 1-25 workouts (`started_at` UTC, `ended_at` or `duration_minutes`, name, notes, bodyweight, exercises with sets: reps, `weight_kg`, rpe, type `normal`/`warmup`/`drop`/`failure`, `duration_s`, `distance_m`, notes, superset label), each with an optional `key`. |
| `update_workout` | Replace one workout (by id) with a complete new version. |
| `delete_workout` | Delete one workout (tombstone) after `confirm: true`. |
| `create_routines` | Create 1-25 routines: name, notes, mode, exercises with planned sets, warm-up sets, note, superset label; optional `key`. |
| `update_routine` / `delete_routine` | Replace / delete a routine by id (delete needs `confirm: true`). |
| `create_exercise` | Add a custom exercise (name, category, type, single-limb flag). Only after you agreed to a new exercise; refuses names that already exist. |

## How it works and what protects it

- Protocol: MCP Streamable HTTP via the official `mcp` Python SDK (2.x), in stateless JSON mode. No sessions, no streaming, so a restart never breaks a connection.
- Login: OAuth 2.1 authorization code with PKCE (S256 only), dynamic client registration, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/mcp`, token revocation at `/revoke`. The sign-in page at `/oauth/consent` checks your existing username and password (scrypt) with the same throttling as the web app login; it is a separate step from the web app's cookie session.
- Every `/mcp` request needs a valid bearer token, otherwise `401` with a `WWW-Authenticate` header.
- Tokens: access tokens last 1 hour, refresh tokens 30 days and rotate on every use. Authorization codes last 10 minutes and work once. Codes, access tokens and refresh tokens are stored only as SHA-256 hashes in Postgres (tables from migration 0003); a leaked dump cannot be replayed. Revoking either token of a connection ends the whole connection. Client secrets (which only identify the app, never you) are kept as issued, because the SDK compares them directly.
- Redirects: a client can register only `https://claude.ai/...` or `https://claude.com/...` callbacks (plus whatever `POS_MCP_EXTRA_REDIRECTS` lists); `/authorize` accepts only a redirect URI the client registered. Registration is open (clients cannot know your server in advance) but capped: at most 100 clients, unused ones are deleted after a day, and 10 registrations per hour per address.
- Tools: every query is parameterised, with no SQL or free-form filter taken from Claude. Inputs have length and range limits, request bodies are capped at 256 KiB, each read runs in a read-only transaction, and a connection may make 60 tool calls per minute (10 for writes). Write tools check the `training:write` scope on every call, validate everything before writing, and run in one transaction under the sync lock.
- Host and Origin headers are checked (DNS rebinding protection) against `POS_PUBLIC_URL`.
- Logs never contain tokens or passwords. The access log does show request paths, which for the sign-in page include a short-lived, single-use request id.

## Proxy

The shipped Caddyfile works unchanged: responses are plain JSON (no server-sent events), the default timeouts are enough, Caddy keeps the `Host` header the app checks, and `encode`/`request_body` settings are compatible. If you put another proxy in front, keep the original `Host` header and forward `X-Forwarded-For` (used for per-address rate limits; `pos serve --behind-proxy` trusts it, so only run it behind your own proxy).

## Not covered

Not verified against the real claude.ai connector flow (it needs the deployed HTTPS address), including which scopes claude.ai actually requests (the sign-in page offers the choice whether or not it asks for write). The OAuth flow, the read and write tools, and the sync round trip are tested in `tests/test_mcp.py`; the web side in `web/tests/repo.test.ts`. Deploying this needs no migration: `docker compose --profile server up -d --build`.
