# Running: plans and results

Phase 5, part A. Detailed run plans live next to the strength routines, and the actual run is attached to a plan. Nothing here talks to a watch company: results come in by **file upload** or by typing them. Automatic Strava/Garmin sync is a later phase and is **not built**.

## Run plans

A plan has a name, a type (easy, long, recovery, intervals, threshold, sprints), an optional date (a local calendar date; no date means a template), notes and ordered steps.

- A **step** has a type (warm-up, run, recovery, rest, cool-down), a length by **time** or by **distance** (never both) and an optional target: a **pace range** (seconds per km), a **heart-rate zone** or range, an **RPE**, **max effort**, or nothing. Targets are stored as typed.
- A **repeat block** repeats steps 2-50 times, one level only. Examples: 6 x [400 m at 4:15-4:25/km + 1:30 recovery]; 3 x [8 min at HR zone 4 + 2 min recovery]; 8 x [60 m max effort + 90 s rest].
- Units are SI: metres, seconds, seconds per km; timestamps UTC. Pace must be 2:00-20:00 per km.

In the app: Routines tab, `+`, "New run plan". Edit steps in a sheet (type, length, target, note, move, duplicate, delete); the repeat block has its own sheet (repetitions, move, ungroup). Duplicate and delete are in the plan's menu. The Log tab shows a card for today's planned run with its steps (the watch records; there is no start-from-plan).

**Heart-rate zones** are a display helper: five bands of your max heart rate (50-60-70-80-90-100 %); if only a threshold heart rate is set, five bands of it (below 85, 85-89, 90-94, 95-99, 100 % and up). Set both in Settings. Without either, zones are shown as "Zone 3" only.

## Adding a result

Log tab, run icon, or "Add the result" on a plan:

1. **From a file** (FIT, GPX or TCX). Export the run from your watch app (Garmin Connect, Zepp/Mi Fitness or similar) and pick the file. I could not verify what exactly each app offers for export, or what its files contain; the parsers follow the open formats and were tested only with synthetic files. If an export is refused, the message says why; please keep such a file out of the repo.
2. **By hand**: date, start time, distance, time, optional heart rates, notes.

Both ways show what was found, propose the plan, and let you confirm or change the link before saving.

### Matching

A run is proposed for the plan that is dated the same **local day** (time zone in Settings, default Europe/Budapest), not already completed by another run, and nearest in distance (or time). If the laps vary like intervals, a structured plan ranks before a steady one, and the other way round. With no candidate the run is saved as an unplanned run. You can re-link or detach any time on the run page; an existing link is never replaced without you choosing it (and the MCP tools refuse without an explicit flag).

### Plan vs actual

Per run: distance, time, pace and heart rate against the plan, each as on target / faster / slower / shorter / longer (above / below for heart rate), plus a one-word headline. Pace is compared overall only for steady plans (every step a run step with one pace range). For structured plans, when the laps line up one-to-one with the plan's steps (watch laps pressed per step), each step is judged on its own. Tolerances: distance and time 5 %, pace 3 s/km outside the range, per-step length 10 %.

## Privacy: no GPS

A watch file holds your route, which shows where you live. The parsers use positions only while reading (to compute distance and splits when a file has no distance) and then discard them. **Stored: start time, distance, moving and elapsed time, average and max heart rate, elevation gain, laps or per-km splits, source, a hash of the file.** The file itself is not kept, and the server rejects any other field. The upload screen says so, and the tests check that no coordinate-like value is persisted. Consequence: no map or route view is possible.

## How it works

- **Sync**: `runPlan` and `run` are new record kinds in `POST /api/sync` (last write wins by `updatedAt`, tombstone deletes), in Dexie schema version 3 and the same pending queue. Migration `0005_run_plans.sql` adds `run_plans` (a document table like `routines`) and extends the existing, so far unused, `runs` table instead of creating a second one (`duration_s` stays the moving time).
- **Idempotency**: the run stores a SHA-256 of the file as `externalId`; the app, the upload preview and the database (a unique index on live runs) all refuse a second run from the same file. A different export of the same activity (e.g. GPX and FIT) is only flagged as "similar".
- **Parsing is server-side** (`POST /api/runs/parse`, signed in): FIT with [fitdecode](https://pypi.org/project/fitdecode/) (MIT), GPX and TCX with the standard library XML parser behind [defusedxml](https://pypi.org/project/defusedxml/) (no entities or DTD, so no XXE). Why server-side: one tested implementation, no big parser in the web bundle, and the same code for every client. The cost: uploads need the server (offline you can still type a run). The file travels as base64 in a JSON body, so the existing "JSON from our own origin" guard and CSP apply unchanged and no multipart dependency is needed. Limit 5 MB, 300,000 points, 500 laps; truncated or CRC-broken FIT, entity tricks and non-running activities are refused with a message.
- **MCP**: see [mcp.md](mcp.md#running-tools).

## Not built yet

- Automatic Strava / Garmin / watch sync (Phase 5 stays open for that).
- Sending plans to the watch (structured workouts).
- Route maps (by design, see above), pace charts, weekly running load.
- Reading files offline.
