"""Remote, read-only MCP server (Streamable HTTP) for the training data, with OAuth 2.1 login.

Mounted by create_app at /mcp when POS_PUBLIC_URL is set. The official `mcp` SDK serves the protocol and the
OAuth endpoints; oauth.py stores clients and tokens in Postgres; the tools below only read, through
personal_os.queries. Stateless JSON responses: no session state, so a restart never breaks a connection and
nothing needs streaming through the proxy.
"""

import json
import time
from collections import defaultdict, deque
from typing import Annotated, Any, Callable, Literal

import anyio.to_thread
from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions, RevocationOptions
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from mcp_types import ToolAnnotations
from psycopg_pool import ConnectionPool
from pydantic import Field
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send
from urllib.parse import urlparse

from .. import queries, run_writes, writes
from . import oauth

MAX_BODY = 256 * 1024  # a batch of 25 workouts fits comfortably
TOOL_CALLS_PER_MINUTE = 60
WRITE_CALLS_PER_MINUTE = 10  # on top of the shared limit above

# Paths the MCP/OAuth app answers; everything else belongs to the web app and /api.
MCP_PATHS = {
    "/mcp", "/authorize", "/token", "/register", "/revoke",
    "/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/mcp",
}
# Some clients look the metadata up at the other RFC-allowed locations; answer them with the same documents.
ALIASES = {
    "/.well-known/oauth-protected-resource": "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server/mcp": "/.well-known/oauth-authorization-server",
}
# (limit, window in seconds) per client address, to slow down guessing and registration spam.
IP_LIMITS = {"/register": (10, 3600), "/token": (60, 600), "/authorize": (60, 600), "/mcp": (600, 60)}


class Window:
    """Sliding-window counter: at most `limit` events per `seconds` for each key."""

    def __init__(self) -> None:
        self.events: dict[str, deque[float]] = defaultdict(deque)

    def hit(self, key: str, limit: int, seconds: float) -> bool:
        q, now = self.events[key], time.monotonic()
        while q and q[0] < now - seconds:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        return True


class Dispatcher:
    """Send MCP and OAuth paths to the SDK app and everything else to the web app; rate-limit by address."""

    def __init__(self, app: ASGIApp, sub: ASGIApp):
        self.app, self.sub, self.window = app, sub, Window()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            path = scope["path"]
            path = ALIASES.get(path, path)
            if path in MCP_PATHS:
                if path in IP_LIMITS:
                    ip = scope["client"][0] if scope.get("client") else "?"
                    limit, seconds = IP_LIMITS[path]
                    if not self.window.hit(f"{ip}|{path}", limit, seconds):
                        await JSONResponse({"error": "rate_limited"}, status_code=429, headers={"Retry-After": str(seconds)})(scope, receive, send)
                        return
                await self.sub({**scope, "path": path}, receive, send)
                return
        await self.app(scope, receive, send)


def build(pool: ConnectionPool, public_url: str, extra_redirects: list[str]) -> tuple[Any, oauth.Provider]:
    """The SDK's ASGI app (MCP endpoint, OAuth endpoints, metadata) and the provider behind it."""
    public_url = public_url.rstrip("/")
    provider = oauth.Provider(pool, public_url, extra_redirects)
    host = urlparse(public_url)
    calls = Window()
    writes_window = Window()

    server = MCPServer(
        "personal-os",
        instructions=(
            "One person's training log: strength workouts, sets, exercises, personal records, routines, weekly/monthly "
            "totals, and running (run plans with steps, and recorded runs with plan-vs-actual). All weights are in kg, distances in "
            "metres, paces in seconds per km and all timestamps are UTC; plan dates are local calendar dates. Start with list_workouts, list_exercises or "
            "get_training_summary; use the ids they return in the other tools. Exercises can be given by id or by name. "
            "The create_*, update_*, delete_* tools change the data and need write access (the user grants it when connecting). "
            "For any bulk upload: call the create tool with dry_run=true first, show the user the summary (dates, resolved "
            "exercise names, set counts) and only then repeat the call with dry_run=false. Never guess an exercise: when a "
            "name is unknown or ambiguous, ask the user, and use create_exercise only if they want a new one. "
            "The same rule holds for run plans: create_run_plans with dry_run=true, show the user a summary (dates, steps, paces), "
            "write only after they agree. Runs come from file upload in the app; you can read them and attach or detach them to plans. "
            "No GPS routes are stored."
        ),
        auth_server_provider=provider,
        auth=AuthSettings(
            issuer_url=public_url,
            resource_server_url=public_url + "/mcp",
            validate_token_resource=False,  # one resource; the provider only issues tokens for it
            client_registration_options=ClientRegistrationOptions(enabled=True, valid_scopes=oauth.ALL_SCOPES, default_scopes=[oauth.SCOPE]),
            revocation_options=RevocationOptions(enabled=True),
        ),
    )

    async def read(fn: Callable[..., Any], *args: Any) -> Any:
        """Run a query on a pooled connection in a worker thread; turn anticipated problems into tool errors."""
        token = get_access_token()
        key = f"{token.client_id}|{token.subject}" if token else "?"
        if not calls.hit(key, TOOL_CALLS_PER_MINUTE, 60):
            raise ToolError("Rate limit reached (60 calls per minute). Wait a moment and try again.")

        def run():
            with pool.connection() as conn:
                with conn.transaction():
                    conn.execute("set transaction read only")
                    return fn(conn, *args)

        try:
            return await anyio.to_thread.run_sync(run)
        except (queries.NotFound, ValueError) as e:
            raise ToolError(str(e)) from None

    async def write(fn: Callable[..., Any], *args: Any) -> Any:
        """Run a write on a pooled connection (the function manages its own transaction and the sync lock).

        Needs the training:write scope, counts against the shared per-connection limit and a lower write limit.
        """
        token = get_access_token()
        if not token or oauth.WRITE_SCOPE not in token.scopes:
            raise ToolError(
                "This connection has read-only access, so it cannot create, change or delete data. To allow that, remove this "
                "connector in claude.ai and add it again, then choose 'read and write' on the sign-in page. "
                "Tell the user this; do not retry.")
        key = f"{token.client_id}|{token.subject}"
        if not calls.hit(key, TOOL_CALLS_PER_MINUTE, 60):
            raise ToolError("Rate limit reached (60 calls per minute). Wait a moment and try again.")
        if not writes_window.hit(key, WRITE_CALLS_PER_MINUTE, 60):
            raise ToolError(f"Write limit reached ({WRITE_CALLS_PER_MINUTE} write calls per minute). Wait a minute and send bigger batches (up to 25 per call).")

        def run():
            with pool.connection() as conn:
                return fn(conn, *args)

        try:
            return await anyio.to_thread.run_sync(run)
        except writes.Rejected as e:
            raise ToolError(json.dumps({"written": False, "errors": e.errors}, ensure_ascii=False)) from None
        except (queries.NotFound, ValueError) as e:
            raise ToolError(str(e)) from None

    read_only = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
    Limit = Annotated[int, Field(ge=1, le=100, description="How many items to return (1-100).")]
    Offset = Annotated[int, Field(ge=0, le=100000, description="How many items to skip, for the next page.")]
    Since = Annotated[str | None, Field(max_length=40, description="Only from this UTC date or time on, e.g. 2026-01-31 or 2026-01-31T08:00:00Z.")]
    Until = Annotated[str | None, Field(max_length=40, description="Only before the end of this UTC date (a date covers the whole day) or before this exact time.")]
    Exercise = Annotated[str, Field(min_length=1, max_length=100, description="An exercise id (from list_exercises) or its name, e.g. 'squat' or 'Bench Press'.")]

    @server.tool(annotations=read_only)
    async def list_workouts(
        limit: Limit = 10, offset: Offset = 0, since: Since = None, until: Until = None,
        exercise: Annotated[str | None, Field(max_length=100, description="Only workouts that include this exercise (id or name).")] = None,
    ) -> dict[str, Any]:
        """List logged workouts, newest first, with a summary of each: date, duration, bodyweight, exercise names,
        number of working sets, total reps and volume (kg). Warm-up sets are not counted. Use the returned `id` with
        get_workout for every set. Supports paging (limit/offset) and filtering by date range or exercise."""
        return await read(lambda c: queries.list_workouts(c, limit, offset, queries.parse_when(since, "since"), queries.parse_when(until, "until", end=True), exercise))

    @server.tool(annotations=read_only)
    async def get_workout(workout_id: Annotated[str, Field(min_length=1, max_length=200, description="A workout id from list_workouts.")]) -> dict[str, Any]:
        """Get one workout in full: every exercise in order with each set (type, weight in kg, reps, RPE, notes).
        Bodyweight exercises list only the added load in weight_kg (0 means bodyweight alone)."""
        return await read(queries.get_workout, workout_id)

    @server.tool(annotations=read_only)
    async def list_exercises(
        query: Annotated[str | None, Field(max_length=100, description="Part of the exercise name, e.g. 'press'.")] = None,
        category: Annotated[str | None, Field(max_length=50, description="Muscle group id, e.g. legs, chest, back, shoulders, biceps, triceps, abs.")] = None,
        limit: Limit = 50, offset: Offset = 0,
    ) -> dict[str, Any]:
        """List exercises, most-trained first, with how many working sets were logged and when each was last done.
        `variant_of` links a variant (e.g. pause squat) to its base lift. Use the `id` in other tools."""
        return await read(queries.list_exercises, query, category, limit, offset)

    @server.tool(annotations=read_only)
    async def get_exercise_history(
        exercise: Exercise, limit: Annotated[int, Field(ge=1, le=50, description="How many sessions to return (1-50).")] = 10,
        since: Since = None, until: Until = None,
    ) -> dict[str, Any]:
        """Session-by-session history of one exercise, newest first: every set (weight kg x reps, RPE) plus per-session
        working sets, volume (kg) and best estimated 1RM. Use it to see what was lifted recently or how a lift was
        progressing set by set."""
        return await read(lambda c: queries.exercise_history(c, exercise, queries.parse_when(since, "since"), queries.parse_when(until, "until", end=True), limit))

    @server.tool(annotations=read_only)
    async def get_exercise_progress(
        exercise: Exercise,
        bucket: Annotated[Literal["session", "week", "month"], Field(description="One point per session, per UTC calendar week or per month.")] = "month",
        limit: Annotated[int, Field(ge=1, le=120, description="How many points to return (newest first).")] = 12,
        since: Since = None, until: Until = None,
    ) -> dict[str, Any]:
        """Strength trend of one exercise over time: for each period the best estimated 1RM (Epley, kg), the heaviest
        weight (kg), total volume (kg), working sets and reps. The right tool for 'how has my squat moved in the
        last 6 months?' (bucket=month, since=a date 6 months back)."""
        return await read(lambda c: queries.exercise_progress(c, exercise, bucket, queries.parse_when(since, "since"), queries.parse_when(until, "until", end=True), limit))

    @server.tool(annotations=read_only)
    async def get_personal_records(
        exercise: Annotated[str | None, Field(max_length=100, description="Only exercises whose name contains this text.")] = None,
        limit: Annotated[int, Field(ge=1, le=100, description="How many exercises to return.")] = 30,
    ) -> dict[str, Any]:
        """Personal records per exercise: the heaviest working set (kg x reps, with date) and the best estimated 1RM
        (Epley, from sets of 1-10 reps). Warm-ups and sets flagged for review are excluded. Sorted by how much the
        exercise has been trained."""
        return await read(queries.personal_records, exercise, limit)

    @server.tool(annotations=read_only)
    async def get_training_summary(
        period: Annotated[Literal["week", "month"], Field(description="Group by UTC calendar week (Monday start) or month.")] = "week",
        count: Annotated[int, Field(ge=1, le=104, description="How many periods to return, newest first.")] = 8,
        since: Since = None, until: Until = None,
    ) -> dict[str, Any]:
        """Weekly or monthly training totals: workouts, training days, minutes, working sets, reps, volume (kg), distinct
        exercises and working sets per muscle group. Periods with no training are left out, not shown as zero."""
        return await read(lambda c: queries.training_summary(c, period, count, queries.parse_when(since, "since"), queries.parse_when(until, "until", end=True)))

    @server.tool(annotations=read_only)
    async def list_routines() -> dict[str, Any]:
        """List the saved workout routines (templates) with their planned exercises, sets and rep targets."""
        return await read(queries.routines)

    # --- Write tools (need the training:write scope) ----------------------------------------------

    additive = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)
    replacing = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=True, openWorldHint=False)
    removing = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=True, openWorldHint=False)
    DryRun = Annotated[bool, Field(description="true = validate and return what WOULD be written, write nothing. Always do this first for bulk uploads and show the user the result.")]
    AllowDuplicate = Annotated[bool, Field(description="Add even if an identical record already exists. Leave false unless the user really wants a second copy.")]
    Confirm = Annotated[bool, Field(description="Must be true. Set it only after the user has agreed to the deletion.")]

    @server.tool(annotations=additive)
    async def create_workouts(
        workouts: Annotated[list[writes.WorkoutIn], Field(min_length=1, max_length=writes.MAX_WORKOUTS_PER_CALL, description="1-25 workouts.")],
        dry_run: DryRun = False, allow_duplicate: AllowDuplicate = False,
    ) -> dict[str, Any]:
        """Create logged workouts (past sessions) that then appear in the web app. Requires write access.

        WORKFLOW for uploading data from notes, spreadsheets or a message: (1) parse the data, (2) call this with dry_run=true
        and show the user the summary it returns (dates, how each exercise name was resolved, set counts, volume), (3) after the
        user agrees call again with dry_run=false. Up to 25 workouts per call; send the same `key` per workout so a retry never
        duplicates it. The whole call is all-or-nothing: one bad item rejects everything and nothing is written.

        Each workout: started_at (UTC ISO; a bare date means 12:00 UTC), ended_at or duration_minutes, optional name, notes,
        bodyweight_kg, and exercises, each with sets (reps, weight_kg, optional rpe, type normal/warmup/drop/failure,
        duration_s/distance_m for timed or distance exercises). All weights in kg, all times UTC. Convert pounds to kg first.

        EXERCISE NAMES are matched against the catalog and aliases ignoring case, accents and punctuation. An unknown or ambiguous
        name is rejected with candidates, never guessed: pick a candidate (resend its exact name or id), or, if none fits, ask the
        user whether to add a new exercise and then call create_exercise. Use list_exercises to look names up beforehand.
        Identical workouts (same start time and sets) already stored are skipped and reported unless allow_duplicate is true."""
        return await write(writes.create_workouts, [w.model_dump() for w in workouts], dry_run, allow_duplicate)

    @server.tool(annotations=replacing)
    async def update_workout(
        workout_id: Annotated[str, Field(min_length=1, max_length=200, description="A workout id from list_workouts.")],
        workout: writes.WorkoutBody, dry_run: DryRun = False,
    ) -> dict[str, Any]:
        """Replace a workout entirely (date, name, notes and every exercise and set) with the given content. Requires write access.
        Send the COMPLETE new workout, not just the change: call get_workout first, apply the user's edit, and send it all.
        Workouts imported from RepCount cannot be changed here (only ones logged in the app or created through this connector).
        Use dry_run=true to preview. Exercise names are matched as in create_workouts."""
        return await write(writes.update_workout, workout_id, workout.model_dump(), dry_run)

    @server.tool(annotations=removing)
    async def delete_workout(
        workout_id: Annotated[str, Field(min_length=1, max_length=200, description="A workout id from list_workouts.")],
        confirm: Confirm = False,
    ) -> dict[str, Any]:
        """Delete one workout permanently. Requires write access. Without confirm=true nothing happens and you get a description
        of what would be deleted: tell the user, and only after they agree call again with confirm=true. Workouts imported from
        RepCount cannot be deleted here."""
        return await write(writes.delete_workout, workout_id, confirm)

    @server.tool(annotations=additive)
    async def create_routines(
        routines: Annotated[list[writes.RoutineIn], Field(min_length=1, max_length=writes.MAX_ROUTINES_PER_CALL, description="1-25 routines.")],
        dry_run: DryRun = False, allow_duplicate: AllowDuplicate = False,
    ) -> dict[str, Any]:
        """Create workout routines (templates) that appear in the web app. Requires write access. Each routine has a name, optional
        notes and exercises with planned working sets and warm-up sets. The app stores no per-set rep or weight targets in a routine
        (it prefills from the latest workout), so put such targets in the exercise note. Same workflow as create_workouts: dry_run=true
        first, show the user, then dry_run=false; use `key` for idempotency; exercise names are matched, never guessed (see
        create_workouts); all-or-nothing. A routine with the same name and exercises as an existing one is skipped unless allow_duplicate."""
        return await write(writes.create_routines, [r.model_dump() for r in routines], dry_run, allow_duplicate)

    @server.tool(annotations=replacing)
    async def update_routine(
        routine_id: Annotated[str, Field(min_length=1, max_length=200, description="A routine id from list_routines.")],
        routine: writes.RoutineBody, dry_run: DryRun = False,
    ) -> dict[str, Any]:
        """Replace a routine entirely with the given content (send the complete new routine; use list_routines first). Requires write
        access. Use dry_run=true to preview. Exercise names are matched as in create_workouts."""
        return await write(writes.update_routine, routine_id, routine.model_dump(), dry_run)

    @server.tool(annotations=removing)
    async def delete_routine(
        routine_id: Annotated[str, Field(min_length=1, max_length=200, description="A routine id from list_routines.")],
        confirm: Confirm = False,
    ) -> dict[str, Any]:
        """Delete one routine permanently. Requires write access. Without confirm=true nothing happens and you get a description of
        what would be deleted: tell the user, and only after they agree call again with confirm=true."""
        return await write(writes.delete_routine, routine_id, confirm)

    @server.tool(annotations=additive)
    async def create_exercise(
        name: Annotated[str, Field(min_length=1, max_length=200, description="e.g. 'Landmine Press'.")],
        category: Annotated[str, Field(min_length=1, max_length=50, description="legs, back, chest, shoulders, triceps, biceps, abs, full-body, cardio, other (or a custom category).")],
        type: Annotated[Literal["weight_reps", "bodyweight_reps", "assisted_bodyweight", "reps_only", "duration", "distance_duration"],
                        Field(description="What a set records: weight_reps (load+reps), bodyweight_reps (added load+reps), assisted_bodyweight, reps_only, duration (time only), distance_duration (cardio).")] = "weight_reps",
        unilateral: Annotated[bool, Field(description="Single arm or single leg.")] = False,
        notes: Annotated[str | None, Field(max_length=1000)] = None,
        dry_run: DryRun = False,
    ) -> dict[str, Any]:
        """Add a new custom exercise to the library. Requires write access. Use ONLY when create_workouts / create_routines rejected a
        name as unknown and the user confirmed they want a new exercise (never to work around an ambiguous name: pick the right
        existing one instead). It refuses names that already exist and lists similar existing exercises."""
        return await write(writes.create_exercise, name, category, type, unilateral, notes, dry_run)

    # --- Running: plans and runs -----------------------------------------------------------------------

    @server.tool(annotations=read_only)
    async def list_run_plans(
        since: Annotated[str | None, Field(max_length=10, description="Only plans dated on or after this local date, YYYY-MM-DD.")] = None,
        until: Annotated[str | None, Field(max_length=10, description="Only plans dated on or before this local date, YYYY-MM-DD.")] = None,
        kind: Annotated[Literal["easy", "long", "recovery", "intervals", "threshold", "sprints"] | None, Field(description="Only this type of run.")] = None,
        templates_only: Annotated[bool, Field(description="Only undated template plans.")] = False,
        limit: Limit = 30, offset: Offset = 0,
    ) -> dict[str, Any]:
        """List run plans (planned runs and undated templates) next to the strength routines, ordered by date. Each has its type, date,
        steps in plain words (e.g. '6 x [400 m run at 4:20-4:30/km; 1:30 recovery]'), planned distance and duration, and the run
        that completed it, if any. Use before planning new weeks so you do not duplicate or clash with existing plans."""
        d = lambda v, n: run_writes.parse_day(v, n).date() if v else None  # noqa: E731
        return await read(lambda c: run_writes.list_run_plans(c, d(since, "since"), d(until, "until"), kind, templates_only, limit, offset))

    @server.tool(annotations=read_only)
    async def get_run_plan(plan_id: Annotated[str, Field(min_length=1, max_length=200, description="A plan id from list_run_plans.")]) -> dict[str, Any]:
        """One run plan in full: every step with its length and target (pace range, heart-rate zone, RPE or max effort), repeat blocks,
        notes, planned totals and whether a run has completed it."""
        return await read(run_writes.get_run_plan, plan_id)

    @server.tool(annotations=read_only)
    async def list_runs(
        since: Since = None, until: Until = None,
        plan_id: Annotated[str | None, Field(max_length=200, description="Only runs attached to this plan.")] = None,
        unplanned_only: Annotated[bool, Field(description="Only runs not attached to any plan.")] = False,
        limit: Limit = 20, offset: Offset = 0,
    ) -> dict[str, Any]:
        """List recorded runs, newest first: start (UTC), distance (m), moving and elapsed time (s), average pace (s per km), heart rate,
        elevation gain, source (manual, fit, gpx, tcx) and the plan each is attached to. Summaries only: no GPS route is stored."""
        return await read(lambda c: run_writes.list_runs(c, run_writes.parse_day(since, "since"), run_writes.parse_day(until, "until", end=True), plan_id, unplanned_only, limit, offset))

    @server.tool(annotations=read_only)
    async def get_run(run_id: Annotated[str, Field(min_length=1, max_length=200, description="A run id from list_runs.")]) -> dict[str, Any]:
        """One run with its laps or splits and, when it is attached to a plan, the plan-vs-actual comparison: distance, time, pace and
        heart rate against the plan (statuses on_target, faster, slower, shorter, longer, above, below), a per-step view when the laps line
        up with the plan's steps, and a one-word headline. For an unplanned run it suggests the plan that fits (same local date, not done yet)."""
        return await read(run_writes.get_run, run_id)

    PlanId = Annotated[str, Field(min_length=1, max_length=200, description="A plan id from list_run_plans.")]
    RunId = Annotated[str, Field(min_length=1, max_length=200, description="A run id from list_runs.")]

    @server.tool(annotations=additive)
    async def create_run_plans(
        plans: Annotated[list[run_writes.RunPlanIn], Field(min_length=1, max_length=run_writes.MAX_PLANS_PER_CALL, description="1-25 run plans.")],
        dry_run: DryRun = False, allow_duplicate: AllowDuplicate = False,
    ) -> dict[str, Any]:
        """Create run plans (detailed planned runs) that appear in the web app next to the strength routines. Requires write access.

        WORKFLOW: (1) first call list_run_plans and list_runs to see what exists and how the user has been running; (2) build the plans;
        (3) call this with dry_run=true and SHOW THE USER the summary (dates, each plan's steps, paces, planned distance); (4) only after
        they agree, call again with dry_run=false. Send a `key` per plan so a retry never duplicates it. All-or-nothing: one bad plan
        rejects everything. Up to 25 plans per call (send several calls for a long block).

        A plan: name, kind (easy, long, recovery, intervals, threshold, sprints), optional date (local calendar date; omit for an undated
        template), notes, and steps in running order. A step: type (warmup, run, recovery, rest, cooldown), exactly one of duration_s
        (seconds) or distance_m (metres), and an optional target: pace (pace_fast_s_per_km and pace_slow_s_per_km, seconds per km; 4:20/km
        is 260; the fast end is the smaller number; allowed 120-1200), hr (hr_zone 1-5, or hr_min_bpm and hr_max_bpm), rpe (1-10) or max
        (all-out effort, e.g. sprints). Repeated work is a block {repeat: n, steps: [...]}, n 2-50, one level only, e.g. 6 x (400 m at
        4:20/km + 90 s recovery). Examples: easy 6 km at 6:10-6:30/km is one run step of 6000 m with pace 370-390; intervals are warm-up
        900 s, repeat 6 of [run 400 m pace 255-265, recovery 90 s], cool-down 600 s; sprints are repeat 8 of [run 60 m target max,
        rest 90 s]. Use the user's actual paces and heart rates, not generic ones, and keep weekly load progression sensible."""
        return await write(run_writes.create_run_plans, [p.model_dump() for p in plans], dry_run, allow_duplicate)

    @server.tool(annotations=replacing)
    async def update_run_plan(plan_id: PlanId, plan: run_writes.RunPlanBody, dry_run: DryRun = False) -> dict[str, Any]:
        """Replace a run plan entirely with the given content. Requires write access. Send the COMPLETE new plan: call get_run_plan first,
        apply the user's change and send everything. Use dry_run=true first and show the user the old and new summary. Runs attached to the
        plan stay attached."""
        return await write(run_writes.update_run_plan, plan_id, plan.model_dump(), dry_run)

    @server.tool(annotations=removing)
    async def delete_run_plan(plan_id: PlanId, confirm: Confirm = False) -> dict[str, Any]:
        """Delete one run plan. Requires write access. Without confirm=true nothing happens and you get a description of what would be
        deleted (runs attached to it keep their data and become unplanned): tell the user, and only after they agree call again with confirm=true."""
        return await write(run_writes.delete_run_plan, plan_id, confirm)

    @server.tool(annotations=replacing)
    async def attach_run_to_plan(
        run_id: RunId, plan_id: PlanId,
        replace_existing: Annotated[bool, Field(description="Move the run from the plan it is linked to. Leave false unless the user asked for it: an existing link is never overwritten silently.")] = False,
        allow_completed: Annotated[bool, Field(description="Attach even though another run already completed this plan.")] = False,
        dry_run: DryRun = False,
    ) -> dict[str, Any]:
        """Link a recorded run to a planned run so plan-vs-actual works. Requires write access. get_run suggests the plan that fits an
        unplanned run (same local date). Refuses when the run is already linked elsewhere or the plan is already done, unless the user
        agreed to override (replace_existing / allow_completed)."""
        return await write(run_writes.attach_run_to_plan, run_id, plan_id, replace_existing, allow_completed, dry_run)

    @server.tool(annotations=replacing)
    async def detach_run_from_plan(run_id: RunId, dry_run: DryRun = False) -> dict[str, Any]:
        """Remove a run's link to its plan; the run keeps all its data and becomes an unplanned run. Requires write access."""
        return await write(run_writes.detach_run_from_plan, run_id, dry_run)

    sub = server.streamable_http_app(
        json_response=True, stateless_http=True, max_request_body_size=MAX_BODY,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=[host.netloc, "localhost", "localhost:*", "127.0.0.1", "127.0.0.1:*"],
            allowed_origins=[f"{host.scheme}://{host.netloc}", "https://claude.ai", "https://claude.com", "http://localhost:*", "http://127.0.0.1:*"],
        ),
    )
    return sub, provider
