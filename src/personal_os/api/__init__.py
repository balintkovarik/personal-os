"""HTTP API for the web app: sign-in and two-way sync. Also serves the built web app.

Run with `uv run pos serve` (or uvicorn personal_os.api:app). Settings come from the environment:
- DATABASE_URL: Postgres connection
- POS_WEB_DIST: folder of the built web app (default web/dist in the repo); not served if missing
- POS_COOKIE_SECURE: "0" only for plain-http development; default sends the cookie over HTTPS only
- POS_PUBLIC_URL: the public https address (e.g. https://train.example.com). Turns on the MCP server at /mcp (see docs/mcp.md)
- POS_MCP_EXTRA_REDIRECTS: optional, comma-separated extra OAuth callback origins (e.g. http://localhost for MCP Inspector)
"""

from __future__ import annotations

import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, Field

from .. import store
from ..config import REPO_ROOT, database_url
from . import auth, mcp, oauth

COOKIE = "pos_session"
MAX_BODY = 20 * 1024 * 1024


class LoginBody(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=1000)


class SyncBody(BaseModel):
    since: int = Field(ge=0)
    changes: list[dict] = Field(default_factory=list, max_length=20000)


def create_app(db_url: str | None = None, web_dist: Path | None = None, public_url: str | None = None) -> FastAPI:
    # Autocommit, with explicit transactions where several statements belong together: a write is committed
    # before its response goes out, so the browser's next request always sees it.
    pool = ConnectionPool(db_url or database_url(), min_size=1, max_size=5, open=False, kwargs={"autocommit": True})
    throttle = auth.Throttle()
    secure = os.environ.get("POS_COOKIE_SECURE", "1") != "0"
    dist = web_dist or Path(os.environ.get("POS_WEB_DIST", REPO_ROOT / "web" / "dist"))

    public_url = public_url if public_url is not None else os.environ.get("POS_PUBLIC_URL", "")
    extra = [u.strip() for u in os.environ.get("POS_MCP_EXTRA_REDIRECTS", "").split(",") if u.strip()]
    # Without a public address there is no MCP server and no OAuth endpoint at all.
    mcp_app, provider = mcp.build(pool, public_url, extra) if public_url else (None, None)

    @asynccontextmanager
    async def lifespan(_app):
        pool.open()
        if mcp_app is not None:
            async with mcp_app.router.lifespan_context(mcp_app):
                yield
        else:
            yield
        pool.close()

    app = FastAPI(title="personal-os", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.pool = pool

    def conn():
        with pool.connection() as c:
            yield c

    if mcp_app is not None:
        # Added first, so it sits inside the security-header middleware below.
        app.add_middleware(mcp.Dispatcher, sub=mcp_app)
        oauth.add_consent_routes(app, provider, auth.check_login, throttle, conn)

    @app.middleware("http")
    async def guard(request: Request, call_next):
        # Mutating API calls must be JSON from our own origin: forms on other sites cannot send that.
        if request.url.path.startswith("/api/") and request.method not in ("GET", "HEAD", "OPTIONS"):
            if not request.headers.get("content-type", "").startswith("application/json"):
                return JSONResponse({"detail": "JSON only"}, status_code=415)
            origin = request.headers.get("origin")
            if origin and origin.split("://", 1)[-1] != request.headers.get("host"):
                return JSONResponse({"detail": "Cross-origin request refused"}, status_code=403)
            if int(request.headers.get("content-length") or 0) > MAX_BODY:
                return JSONResponse({"detail": "Too large"}, status_code=413)
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
            "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        )
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    def current_user(request: Request, c=Depends(conn)) -> tuple[int, str]:
        user = auth.session_user(c, request.cookies.get(COOKIE))
        if not user:
            raise HTTPException(401, "Sign in first")
        return user

    @app.get("/api/health")
    def health(c=Depends(conn)):
        c.execute("select 1")
        return {"ok": True}

    @app.post("/api/auth/login")
    def login(body: LoginBody, request: Request, response: Response, c=Depends(conn)):
        key = f"{request.client.host if request.client else '?'}|{body.username.lower()}"
        if throttle.blocked(key):
            raise HTTPException(429, "Too many attempts")
        user_id = auth.check_login(c, body.username, body.password)
        if user_id is None:
            throttle.fail(key)
            raise HTTPException(401, "Wrong username or password")
        throttle.reset(key)
        token = auth.create_session(c, user_id, request.headers.get("user-agent"))
        response.set_cookie(COOKIE, token, max_age=auth.SESSION_DAYS * 86400, httponly=True, secure=secure, samesite="strict", path="/")
        return {"username": body.username}

    @app.post("/api/auth/logout")
    def logout(request: Request, response: Response, c=Depends(conn)):
        auth.end_session(c, request.cookies.get(COOKIE))
        response.delete_cookie(COOKIE, path="/")
        return {"ok": True}

    @app.get("/api/auth/me")
    def me(user=Depends(current_user)):
        return {"username": user[1]}

    @app.post("/api/sync")
    def sync(body: SyncBody, user=Depends(current_user), c=Depends(conn)):
        with c.transaction():
            # Writes from devices go one at a time, so change numbers are committed in order and no reader skips one.
            c.execute("select pg_advisory_xact_lock(4242)")
            problems, resend = store.apply_changes(c, body.changes)
        # One snapshot for the cursor and the changes, so nothing committed in between is skipped.
        with c.transaction():
            c.execute("set transaction isolation level repeatable read")
            cursor = store.cursor(c)
            changes = store.changes_since(c, body.since, resend)
        return {"cursor": cursor, "changes": changes, "problems": problems}

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH"])
    def api_404(rest: str):
        raise HTTPException(404, "Not found")

    if dist.is_dir():
        index = dist / "index.html"

        @app.get("/{path:path}", include_in_schema=False)
        def web(path: str):
            # Static files from the build; every other path is a route of the single-page app.
            target = (dist / path).resolve()
            if path and target.is_file() and target.is_relative_to(dist.resolve()):
                headers = {"Cache-Control": "public, max-age=31536000, immutable"} if path.startswith("assets/") else {"Cache-Control": "no-cache"}
                return FileResponse(target, headers=headers)
            return FileResponse(index, headers={"Cache-Control": "no-cache"})

    return app


def __getattr__(name: str):
    # `uvicorn personal_os.api:app` builds the app on first use, so importing this module needs no database.
    if name == "app":
        return create_app()
    raise AttributeError(name)
