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

## Session habits

- Start from the current phase in docs/roadmap.md; propose a short plan before building.
- Spell out what the user must do by hand (accounts, payments, DNS, secrets).
- End by committing and updating the README's Status with what changed and what's next.
