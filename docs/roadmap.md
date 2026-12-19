# Personal OS & training app — build guide

Dec 11, 2026 · @Bálint Kovarik

Build your own server-based personal OS one phase at a time, starting with your training data. Every phase leaves you with something that works, so you can pause anywhere without losing progress.

## How to use this guide

- Work top to bottom. Each phase has a goal, a checklist, a "done when" test and a starting prompt for Claude Code.
- Tick items off as you go. When a phase's "done when" is true, move on.
- The prompts are starting points. Add your own details (your sources, your must-haves) before you send them.
- Times are rough estimates for evenings and weekends.

&#91;embedded content: build roadmap · 8 phases\]

Phases 0–3 replace RepCount, and phase 4 makes the data available to Claude. Everything after that adds more of your life to the same system.

## Phase 0 — Secure your data

Goal: your full RepCount history sits in a file you own, before anything else happens. Time: one evening.

- [x] Make sure RepCount Premium is active (export is a Premium feature)
- [x] Export the CSV (Statistics tab, at the bottom)
- [x] Save the untouched original in two places (computer + cloud backup), with the date in the file name
- [x] Turn on Apple Health sync in RepCount as a secondary record
- [x] Open the CSV once and note what's in it: date range, columns, anything odd

**Done when:** you could delete RepCount tomorrow and lose nothing.

**Ask Claude Code:** "Here's my RepCount export. Profile it: date range, number of workouts, exercises, columns, and any data-quality issues."

## Phase 1 — Server foundation

Goal: a small, secure server in the EU that is yours, backed up, and ready to host everything that follows. Time: a weekend.

- [x] Decide: own VPS (e.g. Hetzner, more freedom) or managed platform (less maintenance)
- [x] Buy a domain or pick a subdomain for personal projects
- [x] Create a new public GitHub repo `personal-os`, kept separate from the Kovarik Enterprises repos
- [x] Server set up with Docker, a firewall and automatic security updates
- [ ] Private access for admin tools (e.g. Tailscale); only the app and MCP endpoints are public
- [x] Database running (Postgres)
- [x] Nightly encrypted backups to separate storage, and one test restore that actually works *(restore tested on a fresh backup with the Mac key; still worth checking once that the password-manager key opens a backup too)*
- [x] Secrets kept out of the repo

**Public from day one:**

- [ ] One public repo: `personal-os` holds code, schema and all skills (coach included); personal data, secrets and server access never go in
- [x] Pick a license (MIT or AGPL) and add it on day one
- [x] `.gitignore` blocks `.env`, exports, dumps, backups and uploads before the first commit
- [x] Turn on GitHub secret scanning and push protection
- [ ] Skills describe how to coach and analyse; they read your numbers (PRs, bodyweight, health details) from the database at run time
- [x] Secure defaults: login required, database never exposed to the internet
- [x] README says "personal project, as-is" to set support expectations

**Done when:** you can wipe the server and rebuild it from the repo + backup.

**Ask Claude Code:** "Set up a `personal-os` repo with a Docker Compose stack for a personal server: Postgres, a reverse proxy with HTTPS, and nightly encrypted offsite backups. Walk me through the parts I have to do myself (accounts, DNS, secrets)."

## Phase 2 — Training database + RepCount import

Goal: years of lifting history live in your own database, clean and trustworthy. Time: 1–2 weeks of evenings.

- [x] Agree a simple data model: sessions, exercises, sets, runs, meals, body metrics
- [x] Store everything in kg and UTC from day one
- [x] Build one master exercise list, with aliases for the different spellings
- [x] Write an import script for the RepCount CSV that can be run again safely (no duplicates)
- [x] Spot-check: a few PRs and a few random workouts match what RepCount shows
- [x] Keep the import script — a generic "importer" pattern you'll reuse for every future source

**Done when:** your all-time PRs from the database match RepCount.

**Ask Claude Code:** "Design a database schema for lifting, running, food and body metrics, then write an import script for this RepCount CSV with exercise-name normalization. Show me any rows it can't map."

## Phase 3 — Lifting logger on your iPhone

Goal: a fast logging app on your home screen that replaces RepCount in the gym. Time: 2–3 weeks, then a trial period.

- [x] Write down the must-haves before building (e.g. start session, pick exercise, log set, see last time's numbers, rest timer)
- [x] Build it as a web app (PWA) served from your server, with a login only you can use
- [x] Works offline in the gym; syncs when back online
- [x] Install via Safari: Share → Add to Home Screen
- [x] Log every workout in both apps for 2 weeks and note what annoys you
- [x] Fix the top annoyances, then stop using RepCount

**Done when:** logging a set takes 2 taps or fewer and you no longer open RepCount.

**Ask Claude Code:** "Build a mobile-first PWA for logging lifting workouts on top of my database. Must-haves: \[your list\]. It has to work offline and be installable on iPhone."

## Phase 4 — Personal MCP server: connect Claude

Goal: you can ask Claude about your training in any chat, and log things by talking to it. Time: about a week.

- [x] Decide the first tools Claude gets (e.g. read training history, weekly summary, log a set or a meal)
- [x] ~~Reuse the MCP server template from the Business OS work where it fits~~ *(skipped: built fresh on the official Python SDK)*
- [x] Public HTTPS endpoint with proper login, so claude.ai web and mobile can reach it
- [x] Start read-only; add write tools once reads feel reliable *(write tools are live; an existing connection must be reconnected with "read and write")*
- [x] Add it as a custom connector in Claude
- [ ] Test with real questions, e.g. "How has my squat moved in the last 6 months?"

**Done when:** Claude answers training questions from your real data, on your phone.

**Ask Claude Code:** "Add a remote MCP server to `personal-os` that exposes my training data as tools. Start read-only, with secure auth that works as a claude.ai custom connector."

## Phase 5 — Running, sleep and food

Goal: the rest of your training life flows in automatically or with very little effort. Time: a few weeks, one source at a time.

- [x] Running, phase A: detailed run plans next to the routines, results by FIT/GPX/TCX file upload or by hand, plan vs actual, MCP tools *(no watch connection needed; see docs/running.md)*
- [ ] Running: pick the source you actually use (watch platform, Strava or Apple Health) and sync runs daily *(automatic sync is not built yet)*
- [ ] Apple Health data: start with an iOS Shortcuts automation that sends data to your server; go native only if that isn't enough
- [ ] Sleep and bodyweight: same route as running
- [ ] Food: the lowest-friction option first (photo or one sentence → AI estimates macros → you confirm)
- [ ] Each new source = its own importer, tested for duplicates
- [ ] Add matching MCP tools so Claude can see each new source

**Done when:** a normal week of training, running and eating shows up without you thinking about it.

**Ask Claude Code:** "Add a daily sync of my runs from \[source\] into the database, without duplicates, and expose them through the MCP server." / "Build a quick food-logging flow: photo or text in, estimated macros out, I confirm before it's saved."

## Phase 6 — Dashboards and an AI coach

Goal: the data starts telling you things you wouldn't have noticed. Time: ongoing, small steps.

- [ ] Write down the 5 questions you most want answered (e.g. strength trend, weekly training hours, running vs. lifting balance, protein vs. training load)
- [ ] One simple dashboard page that answers those 5 — nothing more
- [ ] A "coach" skill in the repo: your goals, principles and how you like feedback
- [ ] A weekly review: an automated summary of the week, saved as a note in Obsidian
- [ ] Review it monthly: which numbers changed a decision, and which are just noise?

**Done when:** the weekly review changes at least one thing you do the following week.

**Ask Claude Code:** "Build a dashboard page answering these 5 questions: \[list\]." / "Create a weekly review job that summarizes my training and food and writes it into my Obsidian vault."

## Phase 7 — Grow the personal OS

Goal: every new area of your life plugs into the same server in the same way. Each module = new tables + an importer + MCP tools + (optionally) a screen.

- [ ] Obsidian vault synced to the server so agents can read your notes and journal
- [ ] Next modules, one at a time, only when there's a real need (e.g. investments, habits, reading, health markers)
- [ ] Before each module: what question will this answer, and how does data get in with almost no effort?
- [ ] Every few months, check you still use each module; remove what you don't

**Done when:** never — but each module should be useful on its own the day it ships.

## Working with Claude Code

You decide what and why; Claude Code does the how. These habits keep the build on track.

**Each session:**

1. Open with context: "We're in Phase X of my personal OS. Goal of this session: …"
2. Ask for a short plan first, approve it, then let it build
3. Ask it to explain what you need to do by hand (accounts, payments, DNS, secrets) — those stay with you
4. End with: "Commit, and update the README with what changed and what's next"

**Ground rules:**

- [x] Keep a `CLAUDE.md` in the repo with the principles below, so every session starts with them
- [ ] Personal data stays separate from all company systems
- [ ] You own the data: open formats, a full export always possible
- [ ] Backups are tested, not assumed
- [ ] One phase at a time; no phase starts until the previous one's "done when" is true
- [ ] Logging must stay fast — if adding data becomes a chore, simplify before adding features

**Useful prompts any time:**

- "Review the repo and tell me what's fragile or insecure."
- "I haven't touched this in a month. Summarize where we are and what's next."
- "Is there a simpler way to do this that's good enough?"
