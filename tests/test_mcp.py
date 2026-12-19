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


def authorize_url(info, challenge, redirect=CALLBACK, state="st8", scope="training%3Aread"):
    return ("/authorize?response_type=code&code_challenge_method=S256&scope=" + scope + "&resource=" + PUBLIC + "/mcp"
            f"&client_id={info['client_id']}&redirect_uri={redirect}&code_challenge={challenge}&state={state}")


WRITE_SCOPES = "training%3Aread+training%3Awrite"


def connect_flow(client, password=PASSWORD, scope="training%3Aread", action="approve"):
    """Run registration, authorize, sign-in and token exchange; returns (client_info, token_response)."""
    info = register(client).json()
    verifier, challenge = pkce()
    r = client.get(authorize_url(info, challenge, scope=scope), follow_redirects=False)
    assert r.status_code == 302 and r.headers["location"].startswith(PUBLIC + "/oauth/consent?req=")
    consent = r.headers["location"]
    page = client.get(consent)
    assert page.status_code == 200 and "Claude" in page.text
    assert ("read and write" in page.text) == ("write" in scope)
    req = parse_qs(urlparse(consent).query)["req"][0]
    done = client.post("/oauth/consent", data={"req": req, "username": "me", "password": password, "action": action})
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


@pytest.fixture
def wtoken(client):
    """A connection that was approved with read and write access."""
    info, tok = connect_flow(client, scope=WRITE_SCOPES)
    assert tok.status_code == 200 and tok.json()["scope"] == "training:read training:write"
    return tok.json()["access_token"]


def rpc(client, token, method, params=None, id_=1):
    headers = {**MCP_HEADERS, **({"Authorization": f"Bearer {token}"} if token else {})}
    return client.post("/mcp", headers=headers, json={"jsonrpc": "2.0", "id": id_, "method": method, "params": params or {}})


def call(client, token, name, /, **arguments):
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
         "get_personal_records", "get_training_summary", "list_routines", "list_run_plans", "get_run_plan", "list_runs", "get_run"}


WRITE_TOOLS = {"create_workouts", "update_workout", "delete_workout", "create_routines", "update_routine", "delete_routine", "create_exercise",
               "create_run_plans", "update_run_plan", "delete_run_plan", "attach_run_to_plan", "detach_run_from_plan"}


def test_tool_list_marks_read_and_write_tools(client, token):
    tools = rpc(client, token, "tools/list").json()["result"]["tools"]
    assert {t["name"] for t in tools} == TOOLS | WRITE_TOOLS
    for t in tools:
        assert len(t["description"]) > 60
        assert t["annotations"]["readOnlyHint"] is (t["name"] in TOOLS)
    by = {t["name"]: t for t in tools}
    assert "dry_run" in by["create_workouts"]["inputSchema"]["properties"] and "dry_run=true" in by["create_workouts"]["description"]
    assert "confirm" in by["delete_workout"]["inputSchema"]["properties"]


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
    big = rpc(client, token, "tools/call", {"name": "list_workouts", "arguments": {"since": "x" * 300000}})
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


# --- Write access: scope, consent, tools ---------------------------------------------------------


def db_count(sql, *params):
    from personal_os.db import connect

    with connect(URL) as c:
        return c.execute(sql, params or None).fetchone()[0]


def wk(**kw):
    base = {
        "started_at": "2026-03-02T08:00:00Z", "duration_minutes": 60, "name": "Push",
        "exercises": [
            {"exercise": "Bench Press", "sets": [{"weight_kg": 60, "reps": 8, "type": "warmup"}, {"weight_kg": 80, "reps": 5, "rpe": 8, "notes": "easy"}]},
            {"exercise": "squat", "superset": "A", "note": "belt", "sets": [{"weight_kg": 100, "reps": 5}]},
            {"exercise": "Pull-Up", "superset": "A", "sets": [{"weight_kg": 0, "reps": 8, "type": "failure"}]},
        ],
    }
    return {**base, **kw}


def create(client, token, *workouts, **kw):
    return call(client, token, "create_workouts", workouts=list(workouts), **kw)


def errors_of(text):
    return json.loads(text[text.index("{"):])["errors"]


def app_login(client):
    assert client.post("/api/auth/login", json={"username": "me", "password": PASSWORD}).status_code == 200


def pull(client, since):
    r = client.post("/api/sync", json={"since": since, "changes": []})
    assert r.status_code == 200
    return r.json()


def test_consent_page_says_what_write_access_allows(client):
    info = register(client).json()
    _, challenge = pkce()
    consent = client.get(authorize_url(info, challenge, scope=WRITE_SCOPES), follow_redirects=False).headers["location"]
    page = client.get(consent).text
    assert "create, change and delete your workouts and routines" in page and "read and write" in page
    assert "Sign in, read only" in page
    # An app that asks for nothing specific also gets the choice; one that asks for read only does not.
    unspecified = client.get(authorize_url(info, challenge).replace("&scope=training%3Aread", ""), follow_redirects=False).headers["location"]
    assert "create, change and delete" in client.get(unspecified).text
    only_read = client.get(authorize_url(info, challenge, scope="training%3Aread"), follow_redirects=False).headers["location"]
    assert "create, change and delete" not in client.get(only_read).text and "cannot change anything" in client.get(only_read).text


def test_user_can_choose_read_only_and_write_needs_the_choice(client):
    from personal_os.api import oauth
    from personal_os.db import connect

    info, tok = connect_flow(client, scope=WRITE_SCOPES, action="approve_read")
    assert tok.json()["scope"] == "training:read"
    ro = tok.json()["access_token"]
    assert call(client, ro, "list_routines")[0] is False
    err, msg = call(client, ro, "create_workouts", workouts=[wk()], dry_run=True)
    assert err and "read-only" in msg and "add it again" in msg
    for name, args in (("delete_workout", {"workout_id": "x", "confirm": True}), ("create_exercise", {"name": "A B", "category": "legs"}),
                       ("create_routines", {"routines": [{"name": "r", "exercises": [{"exercise": "squat"}]}]})):
        assert call(client, ro, name, **args)[0] is True
    assert db_count("select count(*) from sessions where uid like 'mcp-%'") == 0

    # A read+write approval, and what `pos connections` shows; a refresh keeps the approved scope.
    info2, tok2 = connect_flow(client, scope=WRITE_SCOPES)
    with connect(URL) as c:
        scopes = sorted(r[5] for r in oauth.list_grants(c))
    assert scopes == ["training:read", "training:read training:write"]
    form = {"grant_type": "refresh_token", "client_id": info2["client_id"], "client_secret": info2["client_secret"]}
    again = client.post("/token", data={**form, "refresh_token": tok2.json()["refresh_token"]}).json()
    assert again["scope"] == "training:read training:write"
    assert call(client, again["access_token"], "create_workouts", workouts=[wk()], dry_run=True)[0] is False
    # A read-only app cannot talk its way into write access through the form.
    _, tok3 = connect_flow(client, scope="training%3Aread", action="approve")
    assert tok3.json()["scope"] == "training:read"


def test_old_read_only_connection_stays_read_only(client):
    from personal_os.db import connect

    info, tok = connect_flow(client)  # the scope the connector had before write access existed
    with connect(URL) as c:
        assert c.execute("select scopes from oauth_grants").fetchone()[0] == "training:read"
    assert call(client, tok.json()["access_token"], "delete_routine", routine_id="x", confirm=True)[0] is True


def test_create_workout_round_trip_and_sync_pull(client, wtoken):
    from personal_os import store
    from personal_os.db import connect

    app_login(client)
    cursor = pull(client, 0)["cursor"]
    err, res = create(client, wtoken, wk(key="n1"))
    assert not err and res["written"] and res["dry_run"] is False and len(res["created"]) == 1
    made = res["created"][0]
    assert made["id"].startswith("mcp-") and made["sets"] == 4 and made["volume_kg"] == 80 * 5 + 100 * 5 + 0
    assert [e["id"] for e in made["exercises"]] == ["bench-press", "squat", "pull-up"] and made["exercises"][0]["match"] == "exact"
    assert made["started_at"] == "2026-03-02T08:00:00.000Z" and made["ended_at"] == "2026-03-02T09:00:00.000Z"

    # The web app gets it through its normal cursor pull, shaped like any app-made record.
    body = pull(client, cursor)
    assert body["cursor"] > cursor and body["problems"] == []
    [change] = [c for c in body["changes"] if c["kind"] == "workout"]
    assert change["id"] == made["id"] and change["deleted"] is False
    w = change["data"]
    assert w["name"] == "Push" and w["bodyweightKg"] is None and w["updatedAt"].endswith("Z")
    assert [b["exerciseId"] for b in w["blocks"]] == ["bench-press", "squat", "pull-up"]
    assert w["blocks"][1]["note"] == "belt" and w["blocks"][1]["supersetId"] == w["blocks"][2]["supersetId"] and "supersetId" not in w["blocks"][0]
    assert w["blocks"][0]["sets"][0]["type"] == "warmup" and w["blocks"][0]["sets"][1]["rpe"] == 8 and w["blocks"][0]["sets"][1]["notes"] == "easy"
    assert w["blocks"][2]["sets"][0]["type"] == "failure" and w["blocks"][2]["sets"][0]["weightKg"] == 0
    assert w["endedAt"] == "2026-03-02T09:00:00.000Z"  # never null: that would look like a workout in progress

    # Same keys as a record the app pushed itself, and the pushed one is stored the same way (source app).
    app_w = {"id": "app1", "name": "Push", "startedAt": "2026-03-03T08:00:00.000Z", "endedAt": "2026-03-03T09:00:00.000Z", "bodyweightKg": None,
             "updatedAt": "2026-03-03T09:00:00.000Z", "blocks": [{"id": "ab", "exerciseId": "squat", "note": "n", "supersetId": "s", "sets": [
                 {"id": "as", "type": "normal", "weightKg": 100, "reps": 5, "rpe": 8, "notes": "x"}]}]}
    client.post("/api/sync", json={"since": 0, "changes": [{"kind": "workout", "id": "app1", "deleted": False, "data": app_w}]})
    back = [c for c in pull(client, 0)["changes"] if c["id"] == "app1"][0]["data"]
    assert set(back) == set(w) and set(back["blocks"][0]) == set(w["blocks"][1]) and set(back["blocks"][0]["sets"][0]) == set(w["blocks"][0]["sets"][1])
    with connect(URL) as c:
        assert c.execute("select source, edited_in_app from sessions where uid = %s", (made["id"],)).fetchone() == ("app", False)
        assert store.cursor(c) == pull(client, 0)["cursor"]

    # The MCP read tools see it too, and it is a normal workout in the totals.
    assert call(client, wtoken, "get_workout", workout_id=made["id"])[1]["exercises"][1]["exercise"] == "Squat"
    assert call(client, wtoken, "list_workouts", since="2026-03-01")[1]["total"] == 2


def test_idempotency_and_duplicate_refusal(client, wtoken):
    assert create(client, wtoken, wk(key="same"))[1]["written"] is True
    err, again = create(client, wtoken, wk(key="same"))
    assert not err and again["created"] == [] and again["written"] is False and "key already used" in again["skipped"][0]["reason"]
    assert db_count("select count(*) from sessions where uid like 'mcp-%'") == 1

    # No key: an exact copy (same start time and sets) is refused, a different one is not.
    err, dup = create(client, wtoken, wk())
    assert dup["created"] == [] and dup["skipped"][0]["existing_id"].startswith("mcp-") and "identical" in dup["skipped"][0]["reason"]
    other = wk()
    other["exercises"][0]["sets"][1]["reps"] = 6
    assert len(create(client, wtoken, other)[1]["created"]) == 1
    assert len(create(client, wtoken, wk(), allow_duplicate=True)[1]["created"]) == 1
    # Two identical items in one call: only one is created.
    batch = create(client, wtoken, wk(started_at="2026-03-09T08:00:00Z"), wk(started_at="2026-03-09T08:00:00Z"))[1]
    assert len(batch["created"]) == 1 and len(batch["skipped"]) == 1 and batch["skipped"][0]["index"] == 1
    # The same key twice in one call is an input error.
    err, msg = create(client, wtoken, wk(key="k"), wk(key="k", started_at="2026-03-10T08:00:00Z"))
    assert err and "used twice" in msg


def test_dry_run_writes_nothing(client, wtoken):
    from personal_os import store
    from personal_os.db import connect

    with connect(URL) as c:
        before = store.cursor(c)
    err, res = create(client, wtoken, wk(started_at="2026-04-01"), dry_run=True)
    assert not err and res["dry_run"] is True and res["written"] is False and res["totals"] == {"workouts": 1, "sets": 4, "volume_kg": 900.0}
    assert res["created"][0]["started_at"] == "2026-04-01T12:00:00.000Z" and "Dry run" in res["next"]
    assert db_count("select count(*) from sessions where uid like 'mcp-%'") == 0
    for name, args in (
        ("create_routines", {"routines": [{"name": "R", "exercises": [{"exercise": "squat"}]}], "dry_run": True}),
        ("create_exercise", {"name": "Landmine Press", "category": "shoulders", "dry_run": True}),
    ):
        assert call(client, wtoken, name, **args)[1]["written"] is False
    with connect(URL) as c:
        assert store.cursor(c) == before
        assert c.execute("select count(*) from routines").fetchone()[0] == 0
        assert c.execute("select count(*) from exercises where slug = 'landmine-press'").fetchone()[0] == 0
    # Dry-run an update and a rejected input as well.
    made = create(client, wtoken, wk())[1]["created"][0]["id"]
    changed = wk(name="Changed")
    del changed["exercises"][2]
    up = call(client, wtoken, "update_workout", workout_id=made, workout=changed, dry_run=True)[1]
    assert up["written"] is False and up["new"]["sets"] == 3 and up["replaced"]["sets"] == 4
    assert call(client, wtoken, "get_workout", workout_id=made)[1]["name"] == "Push"


def test_exercise_matching_ambiguous_and_unknown(client, wtoken):
    app_login(client)
    # Same words in other case/accents/plural resolve; the result says it was a close match when it is not exact.
    s = lambda name: [{"exercise": name, "sets": [{"weight_kg": 10, "reps": 5}]}]  # noqa: E731
    got = create(client, wtoken, wk(exercises=s("PULL UPS")), dry_run=True)[1]["created"][0]["exercises"][0]
    assert got["id"] == "pull-up" and got["match"] == "close"
    assert create(client, wtoken, wk(exercises=s("Bénch  press")), dry_run=True)[1]["created"][0]["exercises"][0]["match"] == "exact"
    assert create(client, wtoken, wk(exercises=s("squat")), dry_run=True)[1]["created"][0]["exercises"][0]["id"] == "squat"

    # Unknown: a clear per-item error with candidates and what to do, and nothing is written.
    err, msg = create(client, wtoken, wk(), wk(started_at="2026-03-05T08:00:00Z", exercises=s("Bench Pres Machine Thing")))
    assert err
    e = errors_of(msg)[0]
    assert e["where"] == "workouts[1].exercises[0].exercise" and "No exercise matches" in e["error"] and "create_exercise" in e["what_to_do"]
    assert any(c["id"] == "bench-press" for c in e["candidates"])
    assert db_count("select count(*) from sessions where uid like 'mcp-%'") == 0

    # Ambiguous: two exercises with the same name are never guessed between.
    ex = lambda i: {"kind": "exercise", "id": i, "deleted": False, "data": {  # noqa: E731
        "id": i, "name": "Mystery Lift", "category": "legs", "type": "weight_reps", "isBodyweight": False, "updatedAt": "2026-01-01T00:00:00.000Z"}}
    client.post("/api/sync", json={"since": 0, "changes": [ex("mystery-a"), ex("mystery-b")]})
    err, msg = create(client, wtoken, wk(exercises=s("mystery lift")))
    assert err and "ambiguous" in errors_of(msg)[0]["error"] and {c["id"] for c in errors_of(msg)[0]["candidates"]} == {"mystery-a", "mystery-b"}
    assert create(client, wtoken, wk(exercises=s("mystery-a")), dry_run=True)[1]["created"][0]["exercises"][0]["id"] == "mystery-a"

    # create_exercise: refuses existing names, validates the category, then the new exercise can be used (and synced).
    err, msg = call(client, wtoken, "create_exercise", name="Pull Ups", category="back")
    assert err and "already exists" in msg
    err, msg = call(client, wtoken, "create_exercise", name="Bench Pres Machine Thing", category="nonsense")
    assert err and "valid_categories" in msg
    cursor = pull(client, 0)["cursor"]
    err, made = call(client, wtoken, "create_exercise", name="Landmine Press", category="Shoulders", type="weight_reps", unilateral=True)
    assert not err and made["exercise"] == {"id": "landmine-press", "name": "Landmine Press", "category": "shoulders", "type": "weight_reps"}
    [ch] = [c for c in pull(client, cursor)["changes"] if c["kind"] == "exercise"]
    assert ch["data"]["name"] == "Landmine Press" and ch["data"]["unilateral"] is True
    assert create(client, wtoken, wk(exercises=s("landmine press")))[1]["written"] is True


def test_exercise_type_rules(client, wtoken):
    call(client, wtoken, "create_exercise", name="Dead Hang", category="back", type="duration")
    call(client, wtoken, "create_exercise", name="Sled Drag", category="cardio", type="distance_duration")
    ok = create(client, wtoken, wk(exercises=[{"exercise": "Dead Hang", "sets": [{"duration_s": 45}]},
                                             {"exercise": "Sled Drag", "sets": [{"distance_m": 40.04, "duration_s": 30}]}]))
    assert ok[1]["written"] is True
    w = call(client, wtoken, "get_workout", workout_id=ok[1]["created"][0]["id"])[1]
    assert w["exercises"][0]["sets"][0]["durationS"] == 45
    err, msg = create(client, wtoken, wk(started_at="2026-05-01", exercises=[{"exercise": "Dead Hang", "sets": [{"reps": 3}]}]))
    assert err and "timed" in errors_of(msg)[0]["error"]
    err, msg = create(client, wtoken, wk(started_at="2026-05-01", exercises=[{"exercise": "Squat", "sets": [{"weight_kg": 50}]}]))
    assert err and "reps" in errors_of(msg)[0]["error"]


def test_input_validation(client, wtoken):
    def bad(**kw):
        r = rpc(client, wtoken, "tools/call", {"name": "create_workouts", "arguments": {"workouts": [wk(**kw)]}})
        result = r.json().get("result")
        return r.status_code != 200 or result["isError"]
    assert bad(started_at="1999-12-31T00:00:00Z") and bad(started_at="2999-01-01T00:00:00Z") and bad(started_at="yesterday")
    assert bad(duration_minutes=None) and bad(duration_minutes=5000) and bad(ended_at="2026-03-02T07:00:00Z", duration_minutes=None)
    assert bad(ended_at="2026-03-04T08:00:00Z", duration_minutes=None)  # longer than a day
    assert bad(bodyweight_kg=900) and bad(name="x" * 201) and bad(exercises=[])
    assert bad(exercises=[{"exercise": "squat", "sets": [{"weight_kg": 5000, "reps": 5}]}])
    assert bad(exercises=[{"exercise": "squat", "sets": [{"weight_kg": 5, "reps": 100000}]}])
    assert bad(exercises=[{"exercise": "squat", "sets": [{"weight_kg": 5, "reps": 5, "rpe": 11}]}])
    assert bad(exercises=[{"exercise": "squat", "sets": [{"weight_kg": 5, "reps": 5, "type": "bogus"}]}])
    assert bad(exercises=[{"exercise": "squat", "sets": [{"weight_kg": 5, "reps": 5}] * 61}])
    assert bad(exercises=[{"exercise": "squat", "sets": [{"reps": 5}], "surprise": 1}])
    assert bad(exercises=[{"exercise": "squat; drop table sessions", "sets": [{"reps": 5}]}])
    # Superset labels must sit on neighbouring exercises.
    sets = [{"weight_kg": 5, "reps": 5}]
    assert bad(exercises=[{"exercise": "squat", "superset": "A", "sets": sets}, {"exercise": "Bench Press", "sets": sets}, {"exercise": "Pull-Up", "superset": "A", "sets": sets}])
    assert rpc(client, wtoken, "tools/call", {"name": "create_workouts", "arguments": {"workouts": [wk()] * 26}}).json()["result"]["isError"]
    # Set-type spellings are accepted; pounds are the caller's job (the field is kg).
    assert create(client, wtoken, wk(exercises=[{"exercise": "squat", "sets": [{"weight_kg": 5, "reps": 5, "type": "Warm-up"}]}]), dry_run=True)[0] is False
    assert db_count("select count(*) from sessions where uid like 'mcp-%'") == 0
    assert db_count("select count(*) from sessions") == 2  # the table is intact


def test_whole_call_rolls_back_when_a_write_fails(client, wtoken, monkeypatch):
    from personal_os import store

    real = store.apply_change
    calls = []

    def flaky(conn, change):
        calls.append(change["id"])
        if len(calls) == 2:
            raise store.Invalid("boom")
        return real(conn, change)

    monkeypatch.setattr(store, "apply_change", flaky)
    err, msg = create(client, wtoken, wk(), wk(started_at="2026-03-05T08:00:00Z"))
    assert err and len(calls) == 2
    monkeypatch.setattr(store, "apply_change", real)
    assert db_count("select count(*) from sessions where uid like 'mcp-%'") == 0  # the first one was rolled back too
    assert db_count("select count(*) from blocks b join sessions s on s.id = b.session_id where s.uid like 'mcp-%'") == 0


def test_update_and_delete_workout_with_tombstone(client, wtoken):
    app_login(client)
    made = create(client, wtoken, wk(key="u"))[1]["created"][0]["id"]
    cursor = pull(client, 0)["cursor"]
    new = wk(name="Pull", started_at="2026-03-02T09:30:00Z", exercises=[{"exercise": "Pull-Up", "sets": [{"weight_kg": 10, "reps": 6}]}])
    err, up = call(client, wtoken, "update_workout", workout_id=made, workout=new)
    assert not err and up["written"] and up["replaced"]["sets"] == 4 and up["new"]["sets"] == 1
    [ch] = [c for c in pull(client, cursor)["changes"] if c["kind"] == "workout"]
    assert ch["id"] == made and ch["data"]["name"] == "Pull" and len(ch["data"]["blocks"]) == 1
    assert db_count("select count(*) from sets s join sessions se on se.id = s.session_id where se.uid = %s", made) == 1
    assert call(client, wtoken, "update_workout", workout_id="nope", workout=new)[0] is True

    # Delete needs an explicit confirm and says what it would delete; then a tombstone reaches the app.
    err, msg = call(client, wtoken, "delete_workout", workout_id=made)
    assert err and "confirm=true" in msg and "would_delete" in msg
    assert call(client, wtoken, "get_workout", workout_id=made)[0] is False
    cursor = pull(client, 0)["cursor"]
    err, gone = call(client, wtoken, "delete_workout", workout_id=made, confirm=True)
    assert not err and gone["deleted"]["id"] == made
    assert [c for c in pull(client, cursor)["changes"] if c["kind"] == "workout"] == [{"kind": "workout", "id": made, "deleted": True}]
    assert call(client, wtoken, "get_workout", workout_id=made)[0] is True
    assert call(client, wtoken, "delete_workout", workout_id=made, confirm=True)[0] is True  # already gone
    # A deleted key cannot silently come back.
    err, msg = create(client, wtoken, wk(key="u"))
    assert err and "deleted" in msg


def test_importer_records_are_protected(client, wtoken):
    app_login(client)
    imported = call(client, wtoken, "list_workouts")[1]["workouts"][0]["id"]
    assert imported.startswith("db-")
    err, msg = call(client, wtoken, "update_workout", workout_id=imported, workout=wk())
    assert err and "RepCount import" in msg
    err, msg = call(client, wtoken, "delete_workout", workout_id=imported, confirm=True)
    assert err and "RepCount import" in msg
    assert call(client, wtoken, "get_workout", workout_id=imported)[1]["exercises"][0]["exercise"] == "Squat"
    assert db_count("select count(*) from sessions where deleted_at is not null") == 0
    # What the app itself pushed is fair game.
    client.post("/api/sync", json={"since": 0, "changes": [{"kind": "workout", "id": "app9", "deleted": False, "data": {
        "id": "app9", "name": "A", "startedAt": "2026-03-03T08:00:00.000Z", "endedAt": "2026-03-03T09:00:00.000Z", "bodyweightKg": None,
        "updatedAt": "2026-03-03T09:00:00.000Z", "blocks": []}}]})
    assert call(client, wtoken, "delete_workout", workout_id="app9", confirm=True)[0] is False


def test_routines_round_trip_and_sync(client, wtoken):
    app_login(client)
    cursor = pull(client, 0)["cursor"]
    spec = {"name": "Upper A", "notes": "heavy", "key": "r1", "exercises": [
        {"exercise": "Bench Press", "sets": 4, "warmup_sets": 2, "note": "5x5 at 80 kg", "superset": "S"}, {"exercise": "Pull-Up", "sets": 3, "superset": "S"}]}
    err, res = call(client, wtoken, "create_routines", routines=[spec])
    assert not err and res["written"] and res["created"][0]["exercises"][0]["id"] == "bench-press"
    rid = res["created"][0]["id"]
    [ch] = [c for c in pull(client, cursor)["changes"] if c["kind"] == "routine"]
    r = ch["data"]
    assert r["id"] == rid and r["name"] == "Upper A" and r["targetMode"] == "latest" and r["position"] == 0 and r["notes"] == "heavy"
    assert r["exercises"][0]["exerciseId"] == "bench-press" and r["exercises"][0]["warmupSets"] == 2 and r["exercises"][0]["sets"] == 4
    assert r["exercises"][0]["supersetId"] == r["exercises"][1]["supersetId"] and "note" not in r["exercises"][1]
    assert call(client, wtoken, "list_routines")[1]["routines"][0]["exercises"][0]["exerciseName"] == "Bench Press"

    again = call(client, wtoken, "create_routines", routines=[spec])[1]
    assert again["created"] == [] and "key already used" in again["skipped"][0]["reason"]
    nokey = {**spec}
    del nokey["key"]
    assert "same name and exercises" in call(client, wtoken, "create_routines", routines=[nokey])[1]["skipped"][0]["reason"]
    assert call(client, wtoken, "create_routines", routines=[{"name": "Bad", "exercises": [{"exercise": "no such lift"}]}])[0] is True
    assert db_count("select count(*) from routines") == 1

    err, up = call(client, wtoken, "update_routine", routine_id=rid, routine={"name": "Upper B", "target_mode": "routine", "exercises": [{"exercise": "squat", "sets": 5}]})
    assert not err and up["replaced"]["name"] == "Upper A"
    got = call(client, wtoken, "list_routines")[1]["routines"][0]
    assert got["name"] == "Upper B" and got["targetMode"] == "routine" and got["position"] == 0

    assert call(client, wtoken, "delete_routine", routine_id=rid)[0] is True  # no confirm
    cursor = pull(client, 0)["cursor"]
    assert call(client, wtoken, "delete_routine", routine_id=rid, confirm=True)[1]["deleted"]["name"] == "Upper B"
    assert [c for c in pull(client, cursor)["changes"] if c["kind"] == "routine"] == [{"kind": "routine", "id": rid, "deleted": True}]
    assert call(client, wtoken, "list_routines")[1]["routines"] == []


def test_writes_take_the_sync_lock(client, wtoken):
    """A write waits while a sync transaction holds the advisory lock, so change numbers stay in order."""
    import threading
    import time

    from personal_os.db import connect

    done = []
    with connect(URL) as holder:
        with holder.transaction():
            holder.execute("select pg_advisory_xact_lock(4242)")
            t = threading.Thread(target=lambda: done.append(create(client, wtoken, wk())))
            t.start()
            time.sleep(0.8)
            assert not done  # blocked behind the lock
    t.join(10)
    assert done and done[0][1]["written"] is True


def test_write_rate_limit(client, wtoken):
    results = [call(client, wtoken, "create_workouts", workouts=[wk()], dry_run=True) for _ in range(12)]
    assert [r[0] for r in results[:10]] == [False] * 10
    assert results[10][0] is True and "Write limit" in results[10][1]
    assert call(client, wtoken, "list_routines")[0] is False  # reads are not blocked by the write limit
