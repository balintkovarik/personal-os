"""API and sync round trips. Runs only when POS_TEST_DATABASE_URL points at a throwaway database."""

import os
from pathlib import Path

import pytest

URL = os.environ.get("POS_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="POS_TEST_DATABASE_URL not set")
FIXTURE = Path(__file__).parent / "fixtures" / "repcount_sample.csv"
JSON = {"Content-Type": "application/json"}


@pytest.fixture
def client(tmp_path):
    from fastapi.testclient import TestClient

    from personal_os.api import create_app
    from personal_os.api.auth import hash_password
    from personal_os.db import connect, migrate, sync_catalog

    with connect(URL) as c:
        c.execute("drop schema public cascade; create schema public")
        c.commit()
        migrate(c)
        with c.transaction():
            sync_catalog(c)
            c.execute("insert into users (username, password_hash) values ('me', %s)", (hash_password("correct horse battery"),))
    os.environ["POS_COOKIE_SECURE"] = "0"
    with TestClient(create_app(URL, web_dist=tmp_path / "none")) as tc:
        yield tc


def login(client):
    r = client.post("/api/auth/login", json={"username": "me", "password": "correct horse battery"})
    assert r.status_code == 200


def workout(id_="w1", updated="2026-12-15T10:00:00.000Z", reps=5, exercise="squat"):
    return {
        "id": id_, "name": "Leg day", "startedAt": "2026-12-15T09:00:00.000Z", "endedAt": "2026-12-15T10:00:00.000Z",
        "bodyweightKg": 80.5, "routineId": "r1", "updatedAt": updated,
        "blocks": [
            {"id": "b1", "exerciseId": exercise, "supersetId": "s1", "note": "deep", "sets": [
                {"id": "x1", "type": "warmup", "weightKg": 60, "reps": 5},
                {"id": "x2", "type": "normal", "weightKg": 100, "reps": reps, "rpe": 8.5, "notes": "good"},
            ]},
            {"id": "b2", "exerciseId": "pull-up", "supersetId": "s1", "sets": [{"id": "x3", "type": "normal", "weightKg": 0, "reps": 8}]},
        ],
    }


def test_sign_in_is_required_and_throttled(client):
    assert client.get("/api/auth/me").status_code == 401
    assert client.post("/api/sync", json={"since": 0, "changes": []}).status_code == 401
    for _ in range(5):
        assert client.post("/api/auth/login", json={"username": "me", "password": "nope"}).status_code == 401
    assert client.post("/api/auth/login", json={"username": "me", "password": "correct horse battery"}).status_code == 429


def test_login_logout_and_csrf_guards(client):
    login(client)
    assert client.get("/api/auth/me").json() == {"username": "me"}
    assert client.post("/api/sync", content="since=0", headers={"Content-Type": "application/x-www-form-urlencoded"}).status_code == 415
    assert client.post("/api/sync", json={"since": 0, "changes": []}, headers={"Origin": "https://evil.example"}).status_code == 403
    client.post("/api/auth/logout", json={})
    assert client.get("/api/auth/me").status_code == 401


def test_push_pull_round_trip(client):
    login(client)
    first = client.post("/api/sync", json={"since": 0, "changes": [
        {"kind": "category", "id": "grip", "deleted": False, "data": {"id": "grip", "name": "Grip", "position": 10, "updatedAt": "2026-12-15T10:00:00.000Z"}},
        {"kind": "exercise", "id": "farmer", "deleted": False, "data": {"id": "farmer", "name": "Farmer Walk", "category": "grip", "type": "distance_duration", "isBodyweight": False, "updatedAt": "2026-12-15T10:00:00.000Z"}},
        {"kind": "workout", "id": "w1", "deleted": False, "data": workout()},
        {"kind": "routine", "id": "r1", "deleted": False, "data": {"id": "r1", "name": "Legs", "position": 0, "targetMode": "latest", "exercises": [{"id": "i", "exerciseId": "squat", "sets": 3, "warmupSets": 1}], "updatedAt": "2026-12-15T10:00:00.000Z"}},
        {"kind": "settings", "id": "settings", "deleted": False, "data": {"unit": "lb", "restSeconds": 90, "autoRest": True, "weightStepKg": 2.5, "updatedAt": "2026-12-15T10:00:00.000Z"}},
    ]}).json()
    assert first["problems"] == []
    got = {(c["kind"], c["id"]): c for c in first["changes"]}
    w = got[("workout", "w1")]["data"]
    assert w == {**workout(), "updatedAt": "2026-12-15T10:00:00.000Z"}
    assert got[("exercise", "farmer")]["data"]["type"] == "distance_duration"
    assert got[("routine", "r1")]["data"]["exercises"][0]["warmupSets"] == 1
    assert got[("settings", "settings")]["data"]["unit"] == "lb"

    # Nothing new since the cursor; then a newer edit wins and an older one is answered with the server copy.
    cur = first["cursor"]
    assert client.post("/api/sync", json={"since": cur, "changes": []}).json()["changes"] == []
    r = client.post("/api/sync", json={"since": cur, "changes": [{"kind": "workout", "id": "w1", "deleted": False, "data": workout(updated="2026-12-15T11:00:00.000Z", reps=6)}]}).json()
    assert r["changes"][0]["data"]["blocks"][0]["sets"][1]["reps"] == 6
    r = client.post("/api/sync", json={"since": r["cursor"], "changes": [{"kind": "workout", "id": "w1", "deleted": False, "data": workout(updated="2026-12-15T09:30:00.000Z", reps=1)}]}).json()
    assert r["changes"][0]["data"]["blocks"][0]["sets"][1]["reps"] == 6

    # Deleting leaves a tombstone that other devices receive.
    r = client.post("/api/sync", json={"since": r["cursor"], "changes": [{"kind": "workout", "id": "w1", "deleted": True}]}).json()
    assert r["changes"] == [{"kind": "workout", "id": "w1", "deleted": True}]
    full = client.post("/api/sync", json={"since": 0, "changes": []}).json()["changes"]
    assert {"kind": "workout", "id": "w1", "deleted": True} in full


def test_bad_records_are_reported_not_fatal(client):
    login(client)
    bad = workout("w2")
    bad["blocks"][0]["sets"][0]["weightKg"] = 123456
    r = client.post("/api/sync", json={"since": 0, "changes": [
        {"kind": "workout", "id": "w2", "deleted": False, "data": bad},
        {"kind": "workout", "id": "w3", "deleted": False, "data": workout("w3")},
        {"kind": "nonsense", "id": "x", "deleted": False, "data": {}},
    ]}).json()
    assert [p["id"] for p in r["problems"]] == ["w2", "x"]
    assert any(c["id"] == "w3" for c in r["changes"])


def test_importer_leaves_app_edits_alone(client):
    from personal_os.db import connect
    from personal_os.importers import repcount

    with connect(URL) as c:
        repcount.load(c, repcount.parse(FIXTURE), "a.csv", "x")
    login(client)
    data = client.post("/api/sync", json={"since": 0, "changes": []}).json()
    imported = [c["data"] for c in data["changes"] if c["kind"] == "workout"]
    assert len(imported) == 2 and imported[0]["id"].startswith("db-")
    edited = {**imported[0], "name": "Renamed", "updatedAt": "2030-01-01T00:00:00.000Z"}
    client.post("/api/sync", json={"since": 0, "changes": [
        {"kind": "workout", "id": edited["id"], "deleted": False, "data": edited},
        {"kind": "workout", "id": imported[1]["id"], "deleted": True},
    ]})
    with connect(URL) as c:
        stats = repcount.load(c, repcount.parse(FIXTURE), "a.csv", "y")
        assert stats["sessions_kept_app_version"] == 2 and stats["sessions_new"] == 0
        assert c.execute("select name from sessions where uid = %s", (edited["id"],)).fetchone()[0] == "Renamed"
        assert c.execute("select count(*) from sets s join sessions se on se.id = s.session_id where se.uid = %s", (imported[1]["id"],)).fetchone()[0] == 0


def test_serves_the_web_app_with_spa_fallback(tmp_path):
    from fastapi.testclient import TestClient

    from personal_os.api import create_app

    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>app</title>")
    (tmp_path / "assets" / "a.js").write_text("x")
    with TestClient(create_app(URL, web_dist=tmp_path)) as tc:
        assert "app" in tc.get("/routines").text
        assert tc.get("/assets/a.js").headers["cache-control"].endswith("immutable")
        assert tc.get("/../../etc/passwd").text.startswith("<!doctype")
        assert tc.get("/api/nope").status_code == 404
        assert "frame-ancestors 'none'" in tc.get("/").headers["content-security-policy"]


def test_prefilled_flag_round_trips(client):
    login(client)
    w = workout()
    w["blocks"][0]["sets"][1]["prefilled"] = True
    got = client.post("/api/sync", json={"since": 0, "changes": [{"kind": "workout", "id": "w1", "deleted": False, "data": w}]}).json()
    data = next(c["data"] for c in got["changes"] if c["kind"] == "workout")
    sets = {s["id"]: s for b in data["blocks"] for s in b["sets"]}
    assert sets["x2"]["prefilled"] is True
    assert "prefilled" not in sets["x1"]  # unflagged sets come back without the key
