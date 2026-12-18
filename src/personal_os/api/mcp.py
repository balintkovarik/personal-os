"""Remote, read-only MCP server (Streamable HTTP) for the training data, with OAuth 2.1 login.

Mounted by create_app at /mcp when POS_PUBLIC_URL is set. The official `mcp` SDK serves the protocol and the
OAuth endpoints; oauth.py stores clients and tokens in Postgres; the tools below only read, through
personal_os.queries. Stateless JSON responses: no session state, so a restart never breaks a connection and
nothing needs streaming through the proxy.
"""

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

from .. import queries
from . import oauth

MAX_BODY = 64 * 1024  # tool arguments are tiny
TOOL_CALLS_PER_MINUTE = 60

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

    server = MCPServer(
        "personal-os",
        instructions=(
            "Read-only access to one person's strength-training log: workouts, sets, exercises, personal records, "
            "routines and weekly/monthly totals. All weights are in kg and all timestamps are UTC. Start with "
            "list_workouts, list_exercises or get_training_summary; use the ids they return in the other tools. "
            "Exercises can be given by id or by name."
        ),
        auth_server_provider=provider,
        auth=AuthSettings(
            issuer_url=public_url,
            resource_server_url=public_url + "/mcp",
            validate_token_resource=False,  # one resource; the provider only issues tokens for it
            client_registration_options=ClientRegistrationOptions(enabled=True, valid_scopes=[oauth.SCOPE], default_scopes=[oauth.SCOPE]),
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

    sub = server.streamable_http_app(
        json_response=True, stateless_http=True, max_request_body_size=MAX_BODY,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=[host.netloc, "localhost", "localhost:*", "127.0.0.1", "127.0.0.1:*"],
            allowed_origins=[f"{host.scheme}://{host.netloc}", "https://claude.ai", "https://claude.com", "http://localhost:*", "http://127.0.0.1:*"],
        ),
    )
    return sub, provider
