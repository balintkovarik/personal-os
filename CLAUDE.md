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

## Session habits

- Start from the current phase in docs/roadmap.md; propose a short plan before building.
- Spell out what the user must do by hand (accounts, payments, DNS, secrets).
- End by committing and updating the README's Status with what changed and what's next.
