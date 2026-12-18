"""MCP server and its OAuth flow, end to end. Runs only when POS_TEST_DATABASE_URL points at a throwaway database."""

import base64
import hashlib
import json
import os
import re
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest

URL = os.environ.get("POS_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="POS_TEST_DATABASE_URL not set")
FIXTURE = Path(__file__).parent / "fixtures" / "repcount_sample.csv"
PUBLIC = "https://train.test"
CALLBACK = "https://claude.ai/api/mcp/auth_callback"
PASSWORD = "correct horse battery"
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


@pytest.fixture
def client(tmp_path):
    from fastapi.testclient import TestClient

    from personal_os.api import create_app
    from personal_os.api.auth import hash_password
    from personal_os.db import connect, migrate, sync_catalog
    from personal_os.importers import repcount

    with connect(URL) as c:
        c.execute("drop schema public cascade; create schema public")
        c.commit()
        migrate(c)
        with c.transaction():
            sync_catalog(c)
            c.execute("insert into users (username, password_hash) values ('me', %s)", (hash_password(PASSWORD),))
        repcount.load(c, repcount.parse(FIXTURE), "a.csv", "x")
    os.environ["POS_COOKIE_SECURE"] = "0"
    with TestClient(create_app(URL, web_dist=tmp_path / "none", public_url=PUBLIC), base_url=PUBLIC) as tc:
        yield tc


def pkce():
    verifier = base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("=")
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    return verifier, challenge


def register(client, redirect=CALLBACK, **extra):
    return client.post("/register", json={
        "redirect_uris": [redirect], "client_name": "Claude", "token_endpoint_auth_method": "client_secret_post",
        "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"], **extra})


def authorize_url(info, challenge, redirect=CALLBACK, state="st8"):
    return ("/authorize?response_type=code&code_challenge_method=S256&scope=training%3Aread&resource=" + PUBLIC + "/mcp"
            f"&client_id={info['client_id']}&redirect_uri={redirect}&code_challenge={challenge}&state={state}")


def connect_flow(client, password=PASSWORD):
    """Run registration, authorize, sign-in and token exchange; returns (client_info, token_response)."""
    info = register(client).json()
    verifier, challenge = pkce()
    r = client.get(authorize_url(info, challenge), follow_redirects=False)
    assert r.status_code == 302 and r.headers["location"].startswith(PUBLIC + "/oauth/consent?req=")
    consent = r.headers["location"]
    page = client.get(consent)
    assert page.status_code == 200 and "read-only" in page.text and "Claude" in page.text
    req = parse_qs(urlparse(consent).query)["req"][0]
    done = client.post("/oauth/consent", data={"req": req, "username": "me", "password": password, "action": "approve"})
    assert done.status_code == 200
    link = re.search(r'id="continue" href="([^"]+)"', done.text).group(1).replace("&amp;", "&")
    assert link.startswith(CALLBACK + "?")
    q = parse_qs(urlparse(link).query)
    assert q["state"] == ["st8"]
    tok = client.post("/token", data={
        "grant_type": "authorization_code", "code": q["code"][0], "redirect_uri": CALLBACK, "code_verifier": verifier,
        "client_id": info["client_id"], "client_secret": info["client_secret"]})
    return info, tok


@pytest.fixture
def token(client):
    info, tok = connect_flow(client)
    assert tok.status_code == 200
    return tok.json()["access_token"]


def rpc(client, token, method, params=None, id_=1):
    headers = {**MCP_HEADERS, **({"Authorization": f"Bearer {token}"} if token else {})}
    return client.post("/mcp", headers=headers, json={"jsonrpc": "2.0", "id": id_, "method": method, "params": params or {}})


def call(client, token, name, **arguments):
    r = rpc(client, token, "tools/call", {"name": name, "arguments": arguments})
    assert r.status_code == 200, r.text
    result = r.json()["result"]
    text = result["content"][0]["text"]
    return result.get("isError", False), (json.loads(text) if not result.get("isError") else text)


# --- Metadata and the 401 ---------------------------------------------------------------


def test_metadata_documents(client):
    meta = client.get("/.well-known/oauth-authorization-server").json()
    assert meta["issuer"] == PUBLIC and meta["authorization_endpoint"] == PUBLIC + "/authorize"
    assert meta["code_challenge_methods_supported"] == ["S256"]
    assert meta["registration_endpoint"] == PUBLIC + "/register" and meta["revocation_endpoint"] == PUBLIC + "/revoke"
    res = client.get("/.well-known/oauth-protected-resource/mcp").json()
    assert res["resource"] == PUBLIC + "/mcp" and res["authorization_servers"] == [PUBLIC + "/"] or res["authorization_servers"] == [PUBLIC]
    assert client.get("/.well-known/oauth-protected-resource").json() == res


def test_mcp_requires_a_bearer_token(client):
    r = rpc(client, None, "tools/list")
    assert r.status_code == 401
    assert 'resource_metadata="https://train.test/.well-known/oauth-protected-resource/mcp"' in r.headers["www-authenticate"]
    assert rpc(client, "not-a-token", "tools/list").status_code == 401
    assert client.get("/mcp").status_code == 401


def test_mcp_is_off_without_public_url(tmp_path):
    from fastapi.testclient import TestClient

    from personal_os.api import create_app

    with TestClient(create_app(URL, web_dist=tmp_path / "none", public_url="")) as tc:
        assert tc.post("/mcp", json={}).status_code in (404, 405)
        assert tc.get("/.well-known/oauth-authorization-server").status_code == 404


# --- OAuth ------------------------------------------------------------------------------


def test_full_oauth_flow_refresh_and_revoke(client):
    info, tok = connect_flow(client)
    assert tok.status_code == 200
    t = tok.json()
    assert t["token_type"] == "Bearer" and t["expires_in"] == 3600 and t["refresh_token"] and t["scope"] == "training:read"
    assert rpc(client, t["access_token"], "tools/list").status_code == 200

    # Refresh rotates: the old refresh token and the old access token stop working.
    form = {"grant_type": "refresh_token", "client_id": info["client_id"], "client_secret": info["client_secret"]}
    new = client.post("/token", data={**form, "refresh_token": t["refresh_token"]})
    assert new.status_code == 200
    n = new.json()
    assert n["access_token"] != t["access_token"] and n["refresh_token"] != t["refresh_token"]
    assert rpc(client, t["access_token"], "tools/list").status_code == 401
    assert client.post("/token", data={**form, "refresh_token": t["refresh_token"]}).status_code == 400
    assert rpc(client, n["access_token"], "tools/list").status_code == 200

    # Revoking the access token ends the whole grant, refresh token included.
    r = client.post("/revoke", data={"token": n["access_token"], "client_id": info["client_id"], "client_secret": info["client_secret"]})
    assert r.status_code == 200
    assert rpc(client, n["access_token"], "tools/list").status_code == 401
    assert client.post("/token", data={**form, "refresh_token": n["refresh_token"]}).status_code == 400


def test_tokens_are_hashed_at_rest(client):
    from personal_os.db import connect

    info, tok = connect_flow(client)
    t = tok.json()
    with connect(URL) as c:
        stored = {r[0] for r in c.execute("select token_hash from oauth_tokens")}
    assert stored == {hashlib.sha256(t["access_token"].encode()).hexdigest(), hashlib.sha256(t["refresh_token"].encode()).hexdigest()}
    assert t["access_token"] not in stored


def test_expired_access_token_is_refused(client, token):
    from personal_os.db import connect

    assert rpc(client, token, "tools/list").status_code == 200
    with connect(URL) as c:
        c.execute("update oauth_tokens set expires_at = now() - interval '1 minute' where kind = 'access'")
    assert rpc(client, token, "tools/list").status_code == 401


def test_code_is_single_use_and_needs_the_right_verifier(client):
    info = register(client).json()
    verifier, challenge = pkce()
    consent = client.get(authorize_url(info, challenge), follow_redirects=False).headers["location"]
    req = parse_qs(urlparse(consent).query)["req"][0]
    page = client.post("/oauth/consent", data={"req": req, "username": "me", "password": PASSWORD, "action": "approve"}).text
    code = parse_qs(urlparse(re.search(r'id="continue" href="([^"]+)"', page).group(1).replace("&amp;", "&")).query)["code"][0]
    form = {"grant_type": "authorization_code", "code": code, "redirect_uri": CALLBACK, "client_id": info["client_id"], "client_secret": info["client_secret"]}
    assert client.post("/token", data={**form, "code_verifier": "x" * 50}).status_code == 400  # wrong PKCE verifier
    assert client.post("/token", data={**form, "code_verifier": verifier}).status_code == 200
    assert client.post("/token", data={**form, "code_verifier": verifier}).status_code == 400  # already used
    # The pending request cannot be finished twice either.
    again = client.post("/oauth/consent", data={"req": req, "username": "me", "password": PASSWORD, "action": "approve"})
    assert "expired" in again.text


def test_wrong_client_secret_is_refused(client):
    info = register(client).json()
    verifier, challenge = pkce()
    consent = client.get(authorize_url(info, challenge), follow_redirects=False).headers["location"]
    req = parse_qs(urlparse(consent).query)["req"][0]
    page = client.post("/oauth/consent", data={"req": req, "username": "me", "password": PASSWORD, "action": "approve"}).text
    code = parse_qs(urlparse(re.search(r'id="continue" href="([^"]+)"', page).group(1).replace("&amp;", "&")).query)["code"][0]
    r = client.post("/token", data={"grant_type": "authorization_code", "code": code, "redirect_uri": CALLBACK, "code_verifier": verifier,
                                    "client_id": info["client_id"], "client_secret": "wrong"})
    assert r.status_code == 401


def test_bad_redirect_uris_are_refused(client):
    for bad in ("https://evil.example/cb", "http://claude.ai/api/mcp/auth_callback", "https://claude.ai.evil.example/cb",
                "https://user@claude.ai/cb", "http://localhost:3000/cb", "javascript:alert(1)"):
        r = register(client, redirect=bad)
        assert r.status_code == 400, bad
        assert r.json()["error"] in ("invalid_redirect_uri", "invalid_client_metadata")
    # A registered client still cannot use a different redirect_uri at /authorize.
    info = register(client).json()
    _, challenge = pkce()
    r = client.get(authorize_url(info, challenge, redirect="https://claude.ai/other"), follow_redirects=False)
    assert r.status_code == 400 and "redirect" in r.text.lower()
    r = client.get(authorize_url({"client_id": "nope"}, challenge), follow_redirects=False)
    assert r.status_code == 400


def test_extra_redirects_from_config(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from personal_os.api import create_app

    monkeypatch.setenv("POS_MCP_EXTRA_REDIRECTS", "http://localhost,https://other.example")
    with TestClient(create_app(URL, web_dist=tmp_path / "none", public_url=PUBLIC), base_url=PUBLIC) as tc:
        assert register(tc, redirect="http://localhost:6274/oauth/callback").status_code == 201
        assert register(tc, redirect="https://other.example/cb").status_code == 201
        assert register(tc, redirect="https://other.example:8443/cb").status_code == 400
        assert register(tc, redirect="http://other.example/cb").status_code == 400


def test_consent_page_wrong_password_deny_and_throttle(client):
    info = register(client).json()
    _, challenge = pkce()
    consent = client.get(authorize_url(info, challenge), follow_redirects=False).headers["location"]
    req = parse_qs(urlparse(consent).query)["req"][0]
    bad = client.post("/oauth/consent", data={"req": req, "username": "me", "password": "nope", "action": "approve"})
    assert bad.status_code == 401 and "Wrong username or password" in bad.text
    assert client.post("/oauth/consent", data={"req": req, "username": "me", "password": "x", "action": "approve"}, headers={"Origin": "https://evil.example"}).status_code == 403
    assert client.get("/oauth/consent?req=bogus").status_code == 400
    for _ in range(4):
        client.post("/oauth/consent", data={"req": req, "username": "me", "password": "nope", "action": "approve"})
    assert client.post("/oauth/consent", data={"req": req, "username": "me", "password": PASSWORD, "action": "approve"}).status_code == 429
    # Denying needs no password and reports access_denied to the app.
    denied = client.post("/oauth/consent", data={"req": req, "action": "deny"})
    assert "error=access_denied" in denied.text and "state=st8" in denied.text


def test_password_change_revokes_connections(client, token):
    from personal_os.cli import revoke_connections_for_user
    from personal_os.db import connect

    # `pos user` sets a new password and must end every connection, like it ends every browser session.

    with connect(URL) as c:
        revoke_connections_for_user(c, "me")
        c.commit()
    assert rpc(client, token, "tools/list").status_code == 401


def test_pos_revoke_helpers(client, token):
    from personal_os.api import oauth
    from personal_os.db import connect

    with connect(URL) as c:
        rows = oauth.list_grants(c)
        assert len(rows) == 1 and rows[0][1] == "Claude" and rows[0][2] == "me"
        assert oauth.revoke_grants(c, rows[0][0]) == 1
        c.commit()
    assert rpc(client, token, "tools/list").status_code == 401


# --- Tools ------------------------------------------------------------------------------


TOOLS = {"list_workouts", "get_workout", "list_exercises", "get_exercise_history", "get_exercise_progress",
         "get_personal_records", "get_training_summary", "list_routines"}


def test_tool_list_is_read_only_with_descriptions(client, token):
    tools = rpc(client, token, "tools/list").json()["result"]["tools"]
    assert {t["name"] for t in tools} == TOOLS
    for t in tools:
        assert len(t["description"]) > 60 and t["annotations"]["readOnlyHint"] is True


def test_list_and_get_workouts(client, token):
    err, data = call(client, token, "list_workouts")
    assert not err and data["total"] == 2 and data["has_more"] is False
    newest = data["workouts"][0]
    assert newest["started_at"] == "2025-07-01T16:00:00.000Z"
    assert newest["exercises"][:2] == ["Squat", "Pull-Up"]
    assert (newest["working_sets"], newest["total_reps"], newest["volume_kg"]) == (4, 25, 1500.0)  # the flagged set is not counted
    assert newest["duration_minutes"] == 70
    page = call(client, token, "list_workouts", limit=1, offset=1)[1]
    assert page["total"] == 2 and len(page["workouts"]) == 1 and page["workouts"][0]["id"] != newest["id"]
    assert call(client, token, "list_workouts", since="2025-07-01")[1]["total"] == 1
    assert call(client, token, "list_workouts", until="2025-07-01")[1]["total"] == 2  # a date covers its whole day
    assert call(client, token, "list_workouts", exercise="bench press")[1]["total"] == 1

    err, w = call(client, token, "get_workout", workout_id=newest["id"])
    assert not err and w["started_at"] == "2025-07-01T16:00:00.000Z"
    assert [b["exercise"] for b in w["exercises"]][:2] == ["Squat", "Pull-Up"]
    assert [s["weight_kg"] for s in w["exercises"][0]["sets"]] == [100.0, 100.0, 100.0]
    assert any(s.get("needsReview") for b in w["exercises"] for s in b["sets"])
    assert call(client, token, "get_workout", workout_id="nope")[0] is True


def test_exercises_history_progress_and_records(client, token):
    err, ex = call(client, token, "list_exercises", query="squat")
    assert not err and {e["id"] for e in ex["exercises"]} >= {"squat", "squat-pause"}
    assert next(e for e in ex["exercises"] if e["id"] == "squat-pause")["variant_of"] == "squat"
    assert call(client, token, "list_exercises", category="legs", limit=1)[1]["limit"] == 1

    hist = call(client, token, "get_exercise_history", exercise="Squat")[1]
    assert hist["exercise_id"] == "squat" and hist["sessions"][0]["date"] == "2025-07-01T16:00:00.000Z"
    top = hist["sessions"][0]
    assert top["best_e1rm_kg"] == round(100 * (1 + 5 / 30), 1) or top["best_e1rm_kg"] > 100
    assert call(client, token, "get_exercise_history", exercise="bench-press")[1]["exercise_id"] == "bench-press"

    prog = call(client, token, "get_exercise_progress", exercise="squat", bucket="month")[1]
    assert prog["points"] and prog["points"][0]["period_start"].startswith("2025-07-01")
    assert prog["points"][0]["max_weight_kg"] == 100.0 and prog["points"][0]["volume_kg"] > 0
    assert call(client, token, "get_exercise_progress", exercise="squat", bucket="session")[1]["points"][0]["date"].startswith("2025-07-01")
    assert call(client, token, "get_exercise_progress", exercise="squat", since="2026-01-01")[1]["points"] == []

    err, msg = call(client, token, "get_exercise_history", exercise="zzz")
    assert err and "No exercise matches" in msg
    recs = call(client, token, "get_personal_records")[1]
    names = {r["exercise"] for r in recs["records"]}
    assert "Dumbbell Curl" not in names  # its only set is flagged for review
    squat = next(r for r in recs["records"] if r["exercise"] == "Squat")
    assert squat["heaviest_set"]["weight_kg"] == 100.0 and squat["best_e1rm"]["e1rm_kg"] > 100
    assert [r["exercise"] for r in call(client, token, "get_personal_records", exercise="pause")[1]["records"]] == ["Pause Squat"]


def test_training_summary_and_routines(client, token):
    from personal_os import store
    from personal_os.db import connect

    s = call(client, token, "get_training_summary", period="month", count=12)[1]
    assert {p["period_start"][:7] for p in s["periods"]} >= {"2025-07"}
    july = next(p for p in s["periods"] if p["period_start"].startswith("2025-07"))
    assert july["workouts"] >= 1 and july["working_sets"] > 0 and "legs" in july["working_sets_by_category"]
    weeks = call(client, token, "get_training_summary", period="week", count=1)[1]
    assert len(weeks["periods"]) == 1

    with connect(URL) as c:
        store.apply_changes(c, [{"kind": "routine", "id": "r1", "deleted": False, "data": {
            "id": "r1", "name": "Legs", "position": 0, "exercises": [{"id": "i", "exerciseId": "squat", "sets": 3}], "updatedAt": "2026-01-01T00:00:00.000Z"}}])
        c.commit()
    routines = call(client, token, "list_routines")[1]["routines"]
    assert routines[0]["name"] == "Legs" and routines[0]["exercises"][0]["exerciseName"] == "Squat"


def test_inputs_are_validated_and_sql_cannot_be_injected(client, token):
    r = rpc(client, token, "tools/call", {"name": "list_workouts", "arguments": {"limit": 100000}})
    assert r.json()["result"]["isError"] is True
    assert call(client, token, "list_workouts", since="not a date")[0] is True
    err, _ = call(client, token, "get_exercise_history", exercise="x' or '1'='1")
    assert err
    err, data = call(client, token, "list_exercises", query="%'; drop table sessions; --")
    assert not err and data["exercises"] == []
    assert call(client, token, "list_workouts")[1]["total"] == 2  # the table is still there
    big = rpc(client, token, "tools/call", {"name": "list_workouts", "arguments": {"since": "x" * 200000}})
    assert big.status_code in (400, 413)


def test_tool_rate_limit(client, token):
    errors = [call(client, token, "list_routines")[0] for _ in range(62)]
    assert errors[:60] == [False] * 60 and errors[60] is True


def test_web_app_and_api_still_work_next_to_mcp(client):
    assert client.get("/api/health").json() == {"ok": True}
    assert client.get("/api/auth/me").status_code == 401
    assert "frame-ancestors 'none'" in client.get("/api/health").headers["content-security-policy"]


def test_consent_form_accepts_same_origin_with_null_origin(client):
    # Real browsers send "Origin: null" on same-origin form posts under Referrer-Policy: no-referrer.
    info = register(client).json()
    _, challenge = pkce()
    consent = client.get(authorize_url(info, challenge), follow_redirects=False).headers["location"]
    req = parse_qs(urlparse(consent).query)["req"][0]
    data = {"req": req, "username": "me", "password": "nope", "action": "approve"}
    same = client.post("/oauth/consent", data=data, headers={"Origin": "null", "Sec-Fetch-Site": "same-origin"})
    assert same.status_code != 403
    cross = client.post("/oauth/consent", data=data, headers={"Origin": "null", "Sec-Fetch-Site": "cross-site"})
    assert cross.status_code == 403
    assert client.post("/oauth/consent", data=data, headers={"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"}).status_code == 403
