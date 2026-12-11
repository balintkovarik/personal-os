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

**Phase 1: server foundation.** The repo is set up; the server isn't bought yet. See [docs/roadmap.md](docs/roadmap.md) for all phases.

## License

[AGPL-3.0](LICENSE)
