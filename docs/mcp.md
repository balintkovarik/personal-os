# MCP server: ask Claude about your training

`pos serve` also runs a remote, **read-only** [MCP](https://modelcontextprotocol.io) server at `https://<your domain>/mcp`. Add it to claude.ai as a custom connector, and Claude (web, desktop and the mobile app) can answer questions about your workouts, lifts and records from your own database. It cannot change any data.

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

Claude then opens a sign-in page on your domain. It names the app asking for access and says it is read-only. Enter your personal-os username and password (the same as for the web app) and press "Sign in and approve". Afterwards the connector should be available in claude.ai on the web and in the mobile app too (connectors are tied to your account; check the mobile app after adding it). In a chat, enable the connector from the tools menu and ask, for example:

- "How has my squat moved in the last 6 months?"
- "What did I train last week, and how much volume per muscle group?"
- "Show my personal records for the bench press."

Plans and availability of custom connectors depend on your Claude plan; if "Add custom connector" is missing, check Anthropic's current documentation for your plan.

## Revoke access

On the server (or anywhere with `DATABASE_URL` set):

```sh
docker compose --profile server exec app pos connections      # list: id, app, user, last used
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

All read-only. Weights are in kg, timestamps in UTC (ISO 8601). A "working set" is a set that is not a warm-up and not flagged for review; records, volume and estimated 1RM (Epley: weight x (1 + reps / 30), sets of 1-10 reps) only count those. Lists are paged with `limit` and `offset`; limits are capped (at most 100 items). Dates are ISO (`2026-03-01`, or `2026-03-01T08:00:00Z`; no zone means UTC; an end date covers the whole day).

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

Write tools (logging a set or a meal by talking to Claude) are not part of this phase.

## How it works and what protects it

- Protocol: MCP Streamable HTTP via the official `mcp` Python SDK (2.x), in stateless JSON mode. No sessions, no streaming, so a restart never breaks a connection.
- Login: OAuth 2.1 authorization code with PKCE (S256 only), dynamic client registration, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/mcp`, token revocation at `/revoke`. The sign-in page at `/oauth/consent` checks your existing username and password (scrypt) with the same throttling as the web app login; it is a separate step from the web app's cookie session.
- Every `/mcp` request needs a valid bearer token, otherwise `401` with a `WWW-Authenticate` header.
- Tokens: access tokens last 1 hour, refresh tokens 30 days and rotate on every use. Authorization codes last 10 minutes and work once. Codes, access tokens and refresh tokens are stored only as SHA-256 hashes in Postgres (tables from migration 0003); a leaked dump cannot be replayed. Revoking either token of a connection ends the whole connection. Client secrets (which only identify the app, never you) are kept as issued, because the SDK compares them directly.
- Redirects: a client can register only `https://claude.ai/...` or `https://claude.com/...` callbacks (plus whatever `POS_MCP_EXTRA_REDIRECTS` lists); `/authorize` accepts only a redirect URI the client registered. Registration is open (clients cannot know your server in advance) but capped: at most 100 clients, unused ones are deleted after a day, and 10 registrations per hour per address.
- Tools: every query is parameterised, with no SQL or free-form filter taken from Claude. Inputs have length and range limits, request bodies are capped at 64 KiB, each query runs in a read-only transaction, and a connection may make 60 tool calls per minute.
- Host and Origin headers are checked (DNS rebinding protection) against `POS_PUBLIC_URL`.
- Logs never contain tokens or passwords. The access log does show request paths, which for the sign-in page include a short-lived, single-use request id.

## Proxy

The shipped Caddyfile works unchanged: responses are plain JSON (no server-sent events), the default timeouts are enough, Caddy keeps the `Host` header the app checks, and `encode`/`request_body` settings are compatible. If you put another proxy in front, keep the original `Host` header and forward `X-Forwarded-For` (used for per-address rate limits; `pos serve --behind-proxy` trusts it, so only run it behind your own proxy).

## Not covered

Not verified against the real claude.ai connector flow (it needs the deployed HTTPS address). The OAuth flow and the tools are tested with the official SDK's OAuth client and in `tests/test_mcp.py`.
