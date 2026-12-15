"""Password hashing (scrypt from the standard library), sign-in sessions and login throttling."""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

import psycopg

SESSION_DAYS = 30
_N, _R, _P = 2**15, 8, 1


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=_N, r=_R, p=_P, maxmem=2**26)
    b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
    return f"scrypt${_N}${_R}${_P}${b64(salt)}${b64(digest)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt, digest = stored.split("$")
        if algo != "scrypt":
            return False
        got = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p), maxmem=2**26)
        return hmac.compare_digest(got, base64.b64decode(digest))
    except (ValueError, TypeError):
        return False


# Spent on unknown usernames, so a wrong name takes as long as a wrong password.
_DUMMY = hash_password(secrets.token_hex(8))


def check_login(conn: psycopg.Connection, username: str, password: str) -> int | None:
    row = conn.execute("select id, password_hash from users where username = %s", (username,)).fetchone()
    if not row:
        verify_password(password, _DUMMY)
        return None
    return row[0] if verify_password(password, row[1]) else None


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_session(conn: psycopg.Connection, user_id: int, user_agent: str | None) -> str:
    token = secrets.token_urlsafe(32)
    with conn.transaction():
        conn.execute("delete from auth_sessions where expires_at < now()")
        conn.execute(
            "insert into auth_sessions (token_hash, user_id, expires_at, user_agent) values (%s, %s, %s, %s)",
            (_token_hash(token), user_id, datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS), (user_agent or "")[:200]),
        )
    return token


def session_user(conn: psycopg.Connection, token: str | None) -> tuple[int, str] | None:
    """The signed-in user for a cookie token; extends the session while it is used."""
    if not token:
        return None
    row = conn.execute(
        """select u.id, u.username, s.expires_at from auth_sessions s join users u on u.id = s.user_id
           where s.token_hash = %s and s.expires_at > now()""",
        (_token_hash(token),),
    ).fetchone()
    if not row:
        return None
    if row[2] - datetime.now(timezone.utc) < timedelta(days=SESSION_DAYS - 1):
        with conn.transaction():
            conn.execute(
                "update auth_sessions set expires_at = %s where token_hash = %s",
                (datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS), _token_hash(token)),
            )
    return row[0], row[1]


def end_session(conn: psycopg.Connection, token: str | None) -> None:
    if token:
        with conn.transaction():
            conn.execute("delete from auth_sessions where token_hash = %s", (_token_hash(token),))


class Throttle:
    """At most `limit` failed logins per key in `window` seconds."""

    def __init__(self, limit: int = 5, window: float = 300):
        self.limit, self.window = limit, window
        self.failures: dict[str, deque[float]] = defaultdict(deque)

    def blocked(self, key: str) -> bool:
        q = self.failures[key]
        while q and q[0] < time.monotonic() - self.window:
            q.popleft()
        return len(q) >= self.limit

    def fail(self, key: str) -> None:
        self.failures[key].append(time.monotonic())

    def reset(self, key: str) -> None:
        self.failures.pop(key, None)
