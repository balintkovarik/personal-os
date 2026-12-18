"""OAuth 2.1 authorization server for the MCP connector, on top of the existing user accounts.

The mcp SDK serves /.well-known/oauth-authorization-server, /register, /authorize, /token and /revoke and
checks PKCE, redirect URIs and client secrets. This module is its storage (Postgres, migration 0003) plus
the one page the SDK leaves to us: the sign-in and approve screen at /oauth/consent.

Everything secret is stored as a SHA-256 hash: authorization codes, access tokens, refresh tokens and the
id of a pending request. Nothing here logs a token or a password.
"""

from __future__ import annotations

import hashlib
import html
import secrets
from typing import Any
from urllib.parse import urlparse

import anyio.to_thread
from fastapi import Depends, Request
from fastapi.responses import HTMLResponse
from mcp.server.auth.provider import (
    AccessToken,
    AuthorizationCode,
    AuthorizationParams,
    AuthorizeError,
    RefreshToken,
    RegistrationError,
    TokenError,
    construct_redirect_uri,
)
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

SCOPE = "training:read"
WRITE_SCOPE = "training:write"  # create, change and delete workouts, routines and custom exercises
ALL_SCOPES = [SCOPE, WRITE_SCOPE]
ACCESS_TTL = 3600  # 1 hour
REFRESH_TTL = 30 * 86400  # 30 days, renewed on every refresh
CODE_TTL = 600
PENDING_TTL = 600
MAX_CLIENTS = 100
LOOPBACK = {"localhost", "127.0.0.1", "[::1]", "::1"}
# Where claude.ai (web and mobile) sends the user back. Anything else must be listed in POS_MCP_EXTRA_REDIRECTS.
CLAUDE_HOSTS = {"claude.ai", "claude.com"}


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def new_secret() -> str:
    return secrets.token_urlsafe(32)


def redirect_allowed(uri: str, extra: list[str]) -> bool:
    """Strict check of a callback URL: HTTPS on a Claude host, or an entry of the operator's own list.

    An extra entry is an origin (https://host or http://localhost). For loopback hosts the port may be anything,
    for others it must match. No fragments, no credentials.
    """
    try:
        u = urlparse(uri)
        port = u.port
    except ValueError:
        return False
    if u.fragment or u.username or u.password or not u.hostname:
        return False
    host = u.hostname.lower()
    if u.scheme == "https" and host in CLAUDE_HOSTS and port in (None, 443):
        return True
    for entry in extra:
        e = urlparse(entry)
        if e.scheme not in ("http", "https") or not e.hostname:
            continue
        if u.scheme == e.scheme and host == e.hostname.lower() and (e.hostname.lower() in LOOPBACK or port == e.port):
            if e.scheme == "http" and host not in LOOPBACK:
                continue  # plain http only for loopback
            return True
    return False


class Provider:
    """OAuthAuthorizationServerProvider backed by Postgres."""

    def __init__(self, pool: ConnectionPool, public_url: str, extra_redirects: list[str] | None = None):
        self.pool = pool
        self.public_url = public_url.rstrip("/")
        self.resource_url = self.public_url + "/mcp"
        self.extra_redirects = extra_redirects or []

    async def _run(self, fn, *args):
        return await anyio.to_thread.run_sync(fn, *args)

    def _db(self, fn):
        with self.pool.connection() as conn:
            return fn(conn)

    # --- Clients -------------------------------------------------------------------

    async def get_client(self, client_id: str) -> OAuthClientInformationFull | None:
        row = await self._run(self._db, lambda c: c.execute("select info from oauth_clients where client_id = %s", (client_id[:100],)).fetchone())
        if not row:
            return None
        info = OAuthClientInformationFull.model_validate(row[0])
        # Clients registered before write access existed know only training:read. Letting every client ask for either
        # scope is safe: what is granted is decided by the user on the consent page, never by the client.
        info.scope = " ".join(ALL_SCOPES)
        return info

    async def register_client(self, client_info: OAuthClientInformationFull) -> None:
        uris = [str(u) for u in client_info.redirect_uris or []]
        if not uris or len(uris) > 5 or not all(redirect_allowed(u, self.extra_redirects) for u in uris):
            raise RegistrationError("invalid_redirect_uri", "redirect_uri is not on this server's allowlist")
        if len(client_info.client_name or "") > 100:
            raise RegistrationError("invalid_client_metadata", "client_name is too long")

        def store(c):
            with c.transaction():
                # Open registration must not fill the table: drop clients nobody ever used, then cap the rest.
                c.execute(
                    """delete from oauth_clients where created_at < now() - interval '1 day'
                       and not exists (select 1 from oauth_grants g where g.client_id = oauth_clients.client_id)"""
                )
                if c.execute("select count(*) from oauth_clients").fetchone()[0] >= MAX_CLIENTS:
                    raise RegistrationError("invalid_client_metadata", "too many registered clients")
                c.execute(
                    "insert into oauth_clients (client_id, info) values (%s, %s)",
                    (client_info.client_id, Jsonb(client_info.model_dump(mode="json", exclude_none=True))),
                )

        await self._run(self._db, store)

    # --- Authorization ---------------------------------------------------------------

    async def authorize(self, client: OAuthClientInformationFull, params: AuthorizationParams) -> str:
        if not redirect_allowed(str(params.redirect_uri), self.extra_redirects):
            raise AuthorizeError("invalid_request", "redirect_uri is not on this server's allowlist")
        if params.resource and params.resource.rstrip("/") not in (self.resource_url, self.public_url):
            raise AuthorizeError("invalid_target", "unknown resource")
        req = new_secret()
        data = {
            "state": params.state, "code_challenge": params.code_challenge, "redirect_uri": str(params.redirect_uri),
            "explicit": params.redirect_uri_provided_explicitly, "resource": params.resource,
            "scopes": params.scopes,  # what the app asked for (None = unspecified); the user's choice is stored at finish()
        }

        def store(c):
            with c.transaction():
                self._gc(c)
                c.execute(
                    "insert into oauth_pending (id_hash, client_id, params, expires_at) values (%s, %s, %s, now() + make_interval(secs => %s))",
                    (digest(req), client.client_id, Jsonb(data), PENDING_TTL),
                )

        await self._run(self._db, store)
        return f"{self.public_url}/oauth/consent?req={req}"

    @staticmethod
    def _gc(c) -> None:
        c.execute("delete from oauth_pending where expires_at < now()")
        c.execute("delete from oauth_codes where expires_at < now()")
        c.execute("delete from oauth_tokens where kind = 'access' and expires_at < now()")
        c.execute("delete from oauth_grants g where not exists (select 1 from oauth_tokens t where t.grant_id = g.id)")

    def pending(self, req: str) -> dict | None:
        """The waiting authorization request with its client, or None if unknown or expired."""
        def read(c):
            return c.execute(
                """select p.params, cl.info from oauth_pending p join oauth_clients cl using (client_id)
                   where p.id_hash = %s and p.expires_at > now()""",
                (digest(req),),
            ).fetchone()

        row = self._db(read)
        return {"params": row[0], "client": row[1]} if row else None

    def finish(self, req: str, user_id: int | None, write: bool = False) -> str | None:
        """Complete a pending request: with a user_id issue a code, with None report access_denied.

        `write` is what the user approved: read-only (False) or read and write (True).

        Returns the URL to send the browser to, or None if the request is gone. A request can be finished once.
        """
        def run(c):
            with c.transaction():
                row = c.execute(
                    "delete from oauth_pending where id_hash = %s and expires_at > now() returning client_id, params",
                    (digest(req),),
                ).fetchone()
                if not row:
                    return None
                client_id, p = row
                if user_id is None:
                    return construct_redirect_uri(p["redirect_uri"], error="access_denied", state=p["state"])
                code = new_secret()
                p = {**p, "scopes": ALL_SCOPES if write else [SCOPE]}
                c.execute(
                    "insert into oauth_codes (code_hash, client_id, user_id, params, expires_at) values (%s, %s, %s, %s, now() + make_interval(secs => %s))",
                    (digest(code), client_id, user_id, Jsonb(p), CODE_TTL),
                )
                return construct_redirect_uri(p["redirect_uri"], code=code, state=p["state"])

        return self._db(run)

    # --- Tokens ----------------------------------------------------------------------

    async def load_authorization_code(self, client: OAuthClientInformationFull, authorization_code: str) -> AuthorizationCode | None:
        def read(c):
            return c.execute(
                "select client_id, user_id, params, extract(epoch from expires_at) from oauth_codes where code_hash = %s",
                (digest(authorization_code),),
            ).fetchone()

        row = await self._run(self._db, read)
        if not row or row[0] != client.client_id:
            return None
        p = row[2]
        return AuthorizationCode(
            code=authorization_code, scopes=p.get("scopes") or [SCOPE], expires_at=float(row[3]), client_id=row[0], code_challenge=p["code_challenge"],
            redirect_uri=p["redirect_uri"], redirect_uri_provided_explicitly=p["explicit"], resource=p.get("resource"), subject=str(row[1]),
        )

    def _issue(self, c, grant_id: int, scopes: str) -> OAuthToken:
        access, refresh = new_secret(), new_secret()
        for token, kind, ttl in ((access, "access", ACCESS_TTL), (refresh, "refresh", REFRESH_TTL)):
            c.execute(
                "insert into oauth_tokens (token_hash, kind, grant_id, expires_at) values (%s, %s, %s, now() + make_interval(secs => %s))",
                (digest(token), kind, grant_id, ttl),
            )
        return OAuthToken(access_token=access, expires_in=ACCESS_TTL, scope=scopes, refresh_token=refresh)

    async def exchange_authorization_code(self, client: OAuthClientInformationFull, authorization_code: AuthorizationCode) -> OAuthToken:
        def run(c):
            with c.transaction():
                # Single use: whoever deletes the row first gets the tokens.
                row = c.execute(
                    "delete from oauth_codes where code_hash = %s and expires_at > now() returning user_id",
                    (digest(authorization_code.code),),
                ).fetchone()
                if not row:
                    raise TokenError("invalid_grant", "authorization code does not exist")
                grant_id = c.execute(
                    "insert into oauth_grants (client_id, user_id, scopes, resource) values (%s, %s, %s, %s) returning id",
                    (client.client_id, row[0], " ".join(authorization_code.scopes), authorization_code.resource),
                ).fetchone()[0]
                return self._issue(c, grant_id, " ".join(authorization_code.scopes))

        return await self._run(self._db, run)

    async def load_refresh_token(self, client: OAuthClientInformationFull, refresh_token: str) -> RefreshToken | None:
        def read(c):
            return c.execute(
                """select g.client_id, g.scopes, extract(epoch from t.expires_at), g.resource, g.user_id
                   from oauth_tokens t join oauth_grants g on g.id = t.grant_id
                   where t.token_hash = %s and t.kind = 'refresh' and t.expires_at > now()""",
                (digest(refresh_token),),
            ).fetchone()

        row = await self._run(self._db, read)
        if not row or row[0] != client.client_id:
            return None
        return RefreshToken(token=refresh_token, client_id=row[0], scopes=row[1].split(), expires_at=int(row[2]), resource=row[3], subject=str(row[4]))

    async def exchange_refresh_token(self, client: OAuthClientInformationFull, refresh_token: RefreshToken, scopes: list[str]) -> OAuthToken:
        def run(c):
            with c.transaction():
                # Rotation: the old refresh token and the old access tokens die, new ones are issued.
                row = c.execute(
                    "delete from oauth_tokens where token_hash = %s and kind = 'refresh' and expires_at > now() returning grant_id",
                    (digest(refresh_token.token),),
                ).fetchone()
                if not row:
                    raise TokenError("invalid_grant", "refresh token does not exist")
                c.execute("delete from oauth_tokens where grant_id = %s and kind = 'access'", (row[0],))
                # A refresh never widens access: the grant keeps the scopes the user approved.
                scopes = c.execute("select scopes from oauth_grants where id = %s", (row[0],)).fetchone()[0]
                new = self._issue(c, row[0], scopes)
                self._gc(c)  # after issuing: a grant with no tokens left is garbage, and this one just got new ones
                return new

        return await self._run(self._db, run)

    async def load_access_token(self, token: str) -> AccessToken | None:
        def read(c):
            row = c.execute(
                """select g.id, g.client_id, g.scopes, extract(epoch from t.expires_at), g.resource, g.user_id, g.last_used_at
                   from oauth_tokens t join oauth_grants g on g.id = t.grant_id
                   where t.token_hash = %s and t.kind = 'access' and t.expires_at > now()""",
                (digest(token),),
            ).fetchone()
            if row:
                c.execute("update oauth_grants set last_used_at = now() where id = %s and (last_used_at is null or last_used_at < now() - interval '1 minute')", (row[0],))
            return row

        row = await self._run(self._db, read)
        if not row:
            return None
        return AccessToken(token=token, client_id=row[1], scopes=row[2].split(), expires_at=int(row[3]), resource=row[4], subject=str(row[5]))

    async def revoke_token(self, token: AccessToken | RefreshToken) -> None:
        """Revoking either token ends the whole grant: the other token stops working too."""
        def run(c):
            c.execute(
                "delete from oauth_grants where id = (select grant_id from oauth_tokens where token_hash = %s)",
                (digest(token.token),),
            )

        await self._run(self._db, run)


# --- Operator commands (pos connections / pos revoke) -----------------------------------


def list_grants(conn) -> list[tuple]:
    return conn.execute(
        """select g.id, coalesce(c.info->>'client_name', c.client_id), u.username, g.created_at, g.last_used_at, g.scopes
           from oauth_grants g join oauth_clients c using (client_id) join users u on u.id = g.user_id order by g.id"""
    ).fetchall()


def revoke_grants(conn, grant_id: int | None = None) -> int:
    """Revoke one grant, or every grant when grant_id is None. Returns how many were removed."""
    if grant_id is None:
        return conn.execute("delete from oauth_grants").rowcount
    return conn.execute("delete from oauth_grants where id = %s", (grant_id,)).rowcount


# --- The sign-in and approve page --------------------------------------------------------

_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>personal-os: connect</title>
<style>
body{{font:16px/1.5 system-ui,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1rem;color:#1a1a1a}}
@media (prefers-color-scheme:dark){{body{{background:#111;color:#eee}}input{{background:#222;color:#eee;border-color:#555}}}}
label{{display:block;margin:.8rem 0 .2rem}} input{{width:100%;box-sizing:border-box;padding:.5rem;font:inherit;border:1px solid #999;border-radius:.4rem}}
.row{{display:flex;gap:.6rem;margin-top:1.2rem}} button{{flex:1;padding:.6rem;font:inherit;border-radius:.4rem;border:1px solid #888;cursor:pointer}}
button.go{{background:#0a6;color:#fff;border-color:#0a6}} .err{{color:#c00}} .small{{font-size:.85rem;opacity:.75}}
</style></head><body>{body}</body></html>"""


def offers_write(requested: list[str] | None) -> bool:
    """Write access is offered unless the app explicitly asked for read access only."""
    return requested is None or WRITE_SCOPE in requested


def _form(req: str, client_name: str, redirect_host: str, error: str = "", write: bool = False) -> str:
    err = f'<p class="err" role="alert">{html.escape(error)}</p>' if error else ""
    if write:
        what = (f"<p><strong>{html.escape(client_name)}</strong> asks for <strong>read and write</strong> access to your training data. "
                "It can read your workouts, exercises, records and routines, and it can "
                "<strong>create, change and delete your workouts and routines</strong> and add exercises. "
                "You can choose read-only below instead.</p>")
        buttons = ('<button class="go" name="action" value="approve">Sign in, read and write</button>'
                   '<button name="action" value="approve_read">Sign in, read only</button>')
    else:
        what = (f"<p><strong>{html.escape(client_name)}</strong> asks for <strong>read-only</strong> access to your training data "
                "(workouts, exercises, records, routines). It cannot change anything.</p>")
        buttons = '<button class="go" name="action" value="approve">Sign in and approve</button>'
    return _PAGE.format(body=f"""
<h1>Connect to personal-os</h1>
{what}
<p class="small">After you approve, your browser returns to {html.escape(redirect_host)}.</p>
{err}
<form method="post" action="/oauth/consent" autocomplete="on">
<input type="hidden" name="req" value="{html.escape(req)}">
<label for="u">Username</label><input id="u" name="username" autocomplete="username" required maxlength="100">
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required maxlength="1000">
<div class="row">{buttons}</div>
<div class="row"><button name="action" value="deny" formnovalidate>Deny</button></div>
</form>""")


def _message(text: str, status: int = 400) -> tuple[str, int]:
    return _PAGE.format(body=f"<h1>personal-os</h1><p>{html.escape(text)}</p>"), status


def _continue(url: str) -> str:
    safe = html.escape(url, quote=True)
    return _PAGE.format(body=f"""<meta http-equiv="refresh" content="0;url={safe}">
<h1>Done</h1><p>Returning to the app. If nothing happens, <a id="continue" href="{safe}">continue</a>.</p>""")


def _same_origin(request: Request) -> bool:
    """True when a form post comes from this site's own consent page.

    Browsers send "Origin: null" for same-origin form posts when the page's referrer policy is
    no-referrer (our security headers set it), so Origin alone would refuse the real form. When the
    browser sends Sec-Fetch-Site (all current ones do) it decides; otherwise fall back to Origin vs Host.
    """
    site = request.headers.get("sec-fetch-site")
    if site is not None:
        return site in ("same-origin", "none")
    origin = request.headers.get("origin")
    return not origin or origin.split("://", 1)[-1] == request.headers.get("host")


def add_consent_routes(app: Any, provider: Provider, check_login, throttle, conn_dep) -> None:
    """Register GET/POST /oauth/consent on the FastAPI app. check_login is auth.check_login."""
    def respond(content: str, status: int = 200) -> HTMLResponse:
        return HTMLResponse(content, status_code=status, headers={"Cache-Control": "no-store"})

    def describe(p: dict) -> tuple[str, str]:
        client = p["client"]
        host = urlparse(p["params"]["redirect_uri"]).hostname or "the app"
        return (client.get("client_name") or "An application")[:100], host

    def page(req: str, p: dict, error: str = "") -> str:
        return _form(req, *describe(p), error=error, write=offers_write(p["params"].get("scopes")))

    @app.get("/oauth/consent", include_in_schema=False)
    async def consent_page(req: str = ""):
        p = await provider._run(provider.pending, req[:100]) if req else None
        if not p:
            return respond(*_message("This authorization request is unknown or has expired. Start again from the app."))
        return respond(page(req, p))

    @app.post("/oauth/consent", include_in_schema=False)
    async def consent_submit(request: Request, c=Depends(conn_dep)):
        if not _same_origin(request):
            return respond(*_message("Cross-origin request refused.", 403))
        if int(request.headers.get("content-length") or 0) > 8192:
            return respond(*_message("Request too large.", 413))
        form = await request.form()
        req, action = str(form.get("req", ""))[:100], str(form.get("action", ""))
        username, password = str(form.get("username", ""))[:100], str(form.get("password", ""))[:1000]
        p = await provider._run(provider.pending, req) if req else None
        if not p:
            return respond(*_message("This authorization request is unknown or has expired. Start again from the app."))
        if action == "deny":
            url = await provider._run(provider.finish, req, None)
            return respond(_continue(url)) if url else respond(*_message("This request has expired."))

        key = f"{request.client.host if request.client else '?'}|{username.lower()}"
        if throttle.blocked(key):
            return respond(page(req, p, "Too many attempts. Wait a few minutes."), 429)
        user_id = await provider._run(check_login, c, username, password)
        if user_id is None:
            throttle.fail(key)
            return respond(page(req, p, "Wrong username or password."), 401)
        throttle.reset(key)
        # Write access only when the app asked for it and the user picked it; anything else is read-only.
        write = action == "approve" and offers_write(p["params"].get("scopes"))
        url = await provider._run(provider.finish, req, user_id, write)
        return respond(_continue(url)) if url else respond(*_message("This request has expired."))
