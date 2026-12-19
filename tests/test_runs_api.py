"""Run plans and runs over the API and MCP: sync, file upload, privacy, tools. Needs POS_TEST_DATABASE_URL (a throwaway database)."""

import base64
import json
import os
from pathlib import Path

import pytest

from test_mcp import PUBLIC, URL, call, client, rpc, token, wtoken  # noqa: F401  (fixtures)

pytestmark = pytest.mark.skipif(not URL, reason="POS_TEST_DATABASE_URL not set")
FIX = Path(__file__).parent / "fixtures"
UPDATED = "2026-03-03T12:00:00.000Z"
STEPS = [{"type": "warmup", "durationS": 900},
         {"repeat": 6, "steps": [{"type": "run", "distanceM": 400, "target": {"kind": "pace", "fastS": 255, "slowS": 265}}, {"type": "recovery", "durationS": 90}]},
         {"type": "cooldown", "durationS": 600}]


def login(client):
    assert client.post("/api/auth/login", json={"username": "me", "password": "correct horse battery"}).status_code == 200


def sync(client, changes, since=0):
    r = client.post("/api/sync", json={"since": since, "changes": changes})
    assert r.status_code == 200, r.text
    return r.json()


def plan_change(id_="p1", updated=UPDATED, **over):
    data = {"id": id_, "name": "6 x 400", "kind": "intervals", "date": "2026-03-03", "steps": STEPS, "updatedAt": updated, **over}
    return {"kind": "runPlan", "id": id_, "deleted": False, "data": data}


def run_change(id_="r1", updated=UPDATED, **over):
    data = {"id": id_, "startedAt": "2026-03-03T07:00:00.000Z", "distanceM": 4400, "movingS": 1646, "avgHr": 150, "maxHr": 175,
            "source": "fit", "externalId": "sha256:abc", "laps": [{"distanceM": 1000, "timeS": 360, "avgHr": 138}], "updatedAt": updated, **over}
    return {"kind": "run", "id": id_, "deleted": False, "data": data}


def upload(client, name="intervals.fit", raw=None):
    raw = raw if raw is not None else (FIX / name).read_bytes()
    return client.post("/api/runs/parse", json={"filename": name, "data": base64.b64encode(raw).decode()})


def by_kind(body, kind):
    return {c["id"]: c for c in body["changes"] if c["kind"] == kind}


@pytest.fixture
def session(client):  # noqa: F811
    login(client)
    return client


# --- Sync ----------------------------------------------------------------------------------------

def test_plans_and_runs_round_trip_through_sync(session):
    body = sync(session, [plan_change(), run_change(planId="p1")])
    assert body["problems"] == []
    again = sync(session, [], since=0)
    plan, run = by_kind(again, "runPlan")["p1"]["data"], by_kind(again, "run")["r1"]["data"]
    assert plan["steps"] == STEPS and plan["date"] == "2026-03-03" and plan["kind"] == "intervals" and plan["updatedAt"] == UPDATED
    assert run["planId"] == "p1" and run["distanceM"] == 4400 and run["laps"] == [{"distanceM": 1000.0, "timeS": 360.0, "avgHr": 138}]
    assert run["source"] == "fit" and run["externalId"] == "sha256:abc" and run["startedAt"] == "2026-03-03T07:00:00.000Z"
    # Only changes after the cursor come back.
    assert sync(session, [], since=again["cursor"])["changes"] == []


def test_last_writer_wins_and_tombstones(session):
    sync(session, [plan_change(name="Newer", updated="2026-03-03T12:00:00.000Z")])
    stale = sync(session, [plan_change(name="Older", updated="2026-03-03T11:00:00.000Z")])
    assert by_kind(stale, "runPlan")["p1"]["data"]["name"] == "Newer"    # the server sends its newer version back
    cursor = sync(session, [])["cursor"]
    sync(session, [{"kind": "runPlan", "id": "p1", "deleted": True}, {"kind": "run", "id": "nothing", "deleted": True}])
    gone = sync(session, [], since=cursor)
    assert by_kind(gone, "runPlan")["p1"] == {"kind": "runPlan", "id": "p1", "deleted": True}


def test_bad_records_are_reported_and_do_not_block_others(session):
    body = sync(session, [plan_change("bad", steps=[{"type": "run"}]), plan_change("good"), run_change("r-bad", distanceM=-5)])
    assert {p["id"] for p in body["problems"]} == {"bad", "r-bad"}
    assert "p1" not in by_kind(body, "runPlan") and "good" in by_kind(body, "runPlan")


def test_the_same_file_cannot_create_a_second_run(session):
    sync(session, [run_change("r1")])
    body = sync(session, [run_change("r2")])  # same externalId under another id
    assert body["problems"][0]["code"] == "duplicate" and body["problems"][0]["id"] == "r2"
    assert set(by_kind(sync(session, []), "run")) == {"r1"}
    # Editing the first run (same id) is fine, and once it is deleted the file may be imported again.
    assert sync(session, [run_change("r1", notes="felt good", updated="2026-03-03T13:00:00.000Z")])["problems"] == []
    sync(session, [{"kind": "run", "id": "r1", "deleted": True}])
    assert sync(session, [run_change("r3", updated="2026-03-03T14:00:00.000Z")])["problems"] == []


def test_coordinates_sent_to_the_server_are_not_stored(session):
    sneaky = run_change(positions=[[12.34567, -45.67891]], lat=12.34567, track="12.34567,-45.67891",
                        laps=[{"distanceM": 1000, "timeS": 360, "lat": 12.34567, "lon": -45.67891}])
    assert sync(session, [sneaky, plan_change(route=[[12.34567, -45.67891]])])["problems"] == []
    from personal_os.db import connect
    with connect(URL) as c:
        dumped = " ".join(r[0] for r in c.execute("select row_to_json(runs)::text from runs union all select row_to_json(run_plans)::text from run_plans"))
    assert "12.34567" not in dumped and "45.67891" not in dumped and "positions" not in dumped and "route" not in dumped


def test_existing_workouts_and_routines_still_sync(session):
    body = sync(session, [], since=0)
    assert any(c["kind"] == "workout" for c in body["changes"]) and body["problems"] == []


# --- Upload ---------------------------------------------------------------------------------------

def test_upload_reads_a_file_proposes_the_plan_and_spots_duplicates(session):
    sync(session, [plan_change("p-int"), plan_change("p-easy", name="Easy", kind="easy", steps=[{"type": "run", "distanceM": 5000}])])
    r = upload(session)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["run"]["source"] == "fit" and body["run"]["distanceM"] == 4400 and len(body["run"]["laps"]) == 10
    assert body["localDate"] == "2026-03-03" and body["duplicateOf"] is None
    assert body["match"]["planId"] == "p-int"          # same day; the laps vary like intervals
    # Nothing is stored by parsing.
    assert not by_kind(sync(session, []), "run")
    # Save it as the app would: then the same file is a duplicate, and the plan is no longer offered.
    run = {**body["run"], "id": "r-new", "planId": "p-int", "updatedAt": UPDATED}
    assert sync(session, [{"kind": "run", "id": "r-new", "deleted": False, "data": run}])["problems"] == []
    again = upload(session).json()
    assert again["duplicateOf"] == "r-new" and again["match"]["planId"] == "p-easy"
    # Another export of the same run (GPX instead of FIT) is flagged as similar, not as a duplicate.
    tcx = upload(session, "intervals.tcx").json()
    assert tcx["duplicateOf"] is None and tcx["similarTo"] == "r-new"


def test_upload_uses_the_time_zone_setting(session):
    sync(session, [plan_change("p-int", date="2026-03-03")])
    sync(session, [{"kind": "settings", "id": "settings", "deleted": False, "data": {"timeZone": "Pacific/Auckland", "updatedAt": UPDATED}}])
    body = upload(session).json()
    assert body["localDate"] == "2026-03-03" and body["match"]["planId"] == "p-int"   # 07:00 UTC is 20:00 on the 3rd in Auckland
    sync(session, [{"kind": "settings", "id": "settings", "deleted": False, "data": {"timeZone": "Pacific/Kiritimati", "updatedAt": "2026-03-04T00:00:00.000Z"}}])
    body = upload(session).json()
    assert body["localDate"] == "2026-03-03" and body["match"]["planId"] == "p-int"   # 21:00 on the 3rd too
    sync(session, [{"kind": "settings", "id": "settings", "deleted": False, "data": {"timeZone": "Pacific/Apia", "updatedAt": "2026-03-05T00:00:00.000Z"}}])
    assert upload(session).json()["localDate"] == "2026-03-03"


def test_upload_needs_sign_in_and_json_from_our_origin(client):  # noqa: F811
    assert upload(client).status_code == 401
    login(client)
    assert client.post("/api/runs/parse", content=b"data", headers={"Content-Type": "application/octet-stream"}).status_code == 415
    assert client.post("/api/runs/parse", content=b"x=1", headers={"Content-Type": "multipart/form-data; boundary=x"}).status_code == 415
    r = client.post("/api/runs/parse", json={"filename": "a.fit", "data": "AAAA"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403


def test_upload_limits_and_hostile_files_are_refused_cleanly(session):
    from personal_os import runfiles
    assert session.post("/api/runs/parse", json={"filename": "a.fit", "data": "not base64!!"}).status_code == 400
    assert upload(session, raw=b"").status_code in (400, 422)
    big = upload(session, "big.gpx", b"<gpx>" + b" " * (runfiles.MAX_BYTES + 10))
    assert big.status_code in (413, 422)
    assert session.post("/api/runs/parse", json={"filename": "a.fit", "data": "A" * (runfiles.MAX_BYTES * 2)}).status_code in (413, 422)
    xxe = b'<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><gpx><trk><name>&xxe;</name></trk></gpx>'
    r = upload(session, "x.gpx", xxe)
    assert r.status_code == 422 and "root:" not in r.text
    assert upload(session, "t.fit", (FIX / "truncated.fit").read_bytes()).status_code == 422
    assert upload(session, "n.txt", b"hello").status_code == 422
    assert session.get("/api/health").status_code == 200  # the server is fine after all that


# --- MCP tools ------------------------------------------------------------------------------------

def mcp_plan(**over):
    return {"name": "Tuesday intervals", "kind": "intervals", "date": "2026-03-03", "key": "w1-tue", "steps": [
        {"type": "warmup", "duration_s": 900},
        {"repeat": 6, "steps": [{"type": "run", "distance_m": 400, "target": {"kind": "pace", "pace_fast_s_per_km": 255, "pace_slow_s_per_km": 265}},
                                {"type": "recovery", "duration_s": 90}]},
        {"type": "cooldown", "duration_s": 600}], **over}


def plans_in_db():
    from personal_os.db import connect
    with connect(URL) as c:
        return c.execute("select uid, doc from run_plans where deleted_at is null").fetchall()


def test_dry_run_writes_nothing_and_a_real_write_matches_app_made_plans(client, wtoken):  # noqa: F811
    err, dry = call(client, wtoken, "create_run_plans", plans=[mcp_plan()], dry_run=True)
    assert not err and dry["dry_run"] is True and dry["written"] is False
    assert dry["created"][0]["steps"][1] == "6 x [400 m run at 4:15-4:25/km; 1:30 recovery]"
    assert plans_in_db() == []
    err, done = call(client, wtoken, "create_run_plans", plans=[mcp_plan()])
    assert not err and done["written"] is True
    pid = done["created"][0]["id"]
    assert pid.startswith("mcp-")
    # The same key again creates nothing; an identical plan under another key is skipped as a duplicate.
    assert call(client, wtoken, "create_run_plans", plans=[mcp_plan()])[1]["skipped"][0]["reason"].startswith("key already used")
    assert "identical plan" in call(client, wtoken, "create_run_plans", plans=[mcp_plan(key="other")])[1]["skipped"][0]["reason"]
    assert len(plans_in_db()) == 1
    # It arrives in the app in exactly the shape an app-made plan has.
    login(client)
    stored = by_kind(sync(client, []), "runPlan")[pid]["data"]
    assert stored["steps"] == STEPS and stored["kind"] == "intervals" and stored["date"] == "2026-03-03"
    assert set(stored) == {"id", "name", "kind", "date", "steps", "updatedAt"}
    app_made = by_kind(sync(client, [plan_change("app-plan")]), "runPlan")["app-plan"]["data"]
    assert set(app_made) == set(stored)


def test_plan_validation_errors_name_the_problem_and_nothing_is_written(client, wtoken):  # noqa: F811
    bad_pace = mcp_plan()
    bad_pace["steps"][1]["steps"][0]["target"]["pace_fast_s_per_km"] = 100
    err, text = call(client, wtoken, "create_run_plans", plans=[bad_pace])
    assert err
    too_many = mcp_plan()
    too_many["steps"][1]["repeat"] = 51
    assert call(client, wtoken, "create_run_plans", plans=[too_many])[0]
    both = mcp_plan()
    both["steps"][0]["distance_m"] = 100
    err, text = call(client, wtoken, "create_run_plans", plans=[mcp_plan(key="ok"), both])
    assert err and "exactly one" in text and plans_in_db() == []
    assert call(client, wtoken, "create_run_plans", plans=[mcp_plan(key=str(i)) for i in range(26)])[0]
    nested = mcp_plan()
    nested["steps"][1]["steps"].append({"repeat": 2, "steps": [{"type": "run", "duration_s": 10}]})
    assert call(client, wtoken, "create_run_plans", plans=[nested])[0]


def test_read_only_connections_cannot_write_plans(client, token):  # noqa: F811
    err, text = call(client, token, "create_run_plans", plans=[mcp_plan()])
    assert err and "read-only" in text
    for tool, args in (("update_run_plan", {"plan_id": "x", "plan": {k: v for k, v in mcp_plan().items() if k != "key"}}), ("delete_run_plan", {"plan_id": "x", "confirm": True}),
                       ("attach_run_to_plan", {"run_id": "x", "plan_id": "y"}), ("detach_run_from_plan", {"run_id": "x"})):
        err, text = call(client, token, tool, **args)
        assert err and "read-only" in text, tool
    assert plans_in_db() == []
    assert call(client, token, "list_run_plans")[0] is False    # reads work
    assert rpc(client, None, "tools/call", {"name": "list_runs", "arguments": {}}).status_code == 401


def test_list_get_update_delete_plans(client, wtoken):  # noqa: F811
    pid = call(client, wtoken, "create_run_plans", plans=[mcp_plan(), mcp_plan(key="tmpl", name="Template", date=None, kind="easy",
                                                                       steps=[{"type": "run", "distance_m": 6000, "target": {"kind": "pace", "pace_fast_s_per_km": 370, "pace_slow_s_per_km": 390}}])])[1]["created"]
    ids = {p["name"]: p["id"] for p in pid}
    listing = call(client, wtoken, "list_run_plans")[1]
    assert listing["total"] == 2 and [p["name"] for p in listing["plans"]] == ["Tuesday intervals", "Template"]  # dated first
    assert call(client, wtoken, "list_run_plans", templates_only=True)[1]["total"] == 1
    assert call(client, wtoken, "list_run_plans", since="2026-03-04")[1]["total"] == 0
    assert call(client, wtoken, "list_run_plans", kind="easy")[1]["total"] == 1
    got = call(client, wtoken, "get_run_plan", plan_id=ids["Template"])[1]
    assert got["steps"] == ["6 km run at 6:10-6:30/km"] and got["planned_distance_m"] == 6000
    new = mcp_plan(name="Renamed")
    del new["key"]
    err, upd = call(client, wtoken, "update_run_plan", plan_id=ids["Tuesday intervals"], plan=new, dry_run=True)
    assert not err and upd["new"]["name"] == "Renamed" and call(client, wtoken, "get_run_plan", plan_id=ids["Tuesday intervals"])[1]["name"] == "Tuesday intervals"
    assert not call(client, wtoken, "update_run_plan", plan_id=ids["Tuesday intervals"], plan=new)[0]
    err, text = call(client, wtoken, "delete_run_plan", plan_id=ids["Template"])
    assert err and "confirm=true" in text and len(plans_in_db()) == 2
    assert call(client, wtoken, "delete_run_plan", plan_id=ids["Template"], confirm=True)[1]["deleted"]["name"] == "Template"
    assert len(plans_in_db()) == 1
    assert call(client, wtoken, "get_run_plan", plan_id=ids["Template"])[0]
    login(client)
    assert by_kind(sync(client, []), "runPlan")[ids["Template"]]["deleted"] is True


def test_runs_comparison_and_attach_detach(client, wtoken):  # noqa: F811
    pid = call(client, wtoken, "create_run_plans", plans=[mcp_plan()])[1]["created"][0]["id"]
    other = call(client, wtoken, "create_run_plans", plans=[mcp_plan(key="b", name="Other day", date="2026-03-10")])[1]["created"][0]["id"]
    login(client)
    laps = [{"distanceM": 2400, "timeS": 900}]
    for i in range(6):
        laps += [{"distanceM": 400, "timeS": 104}, {"distanceM": 200, "timeS": 90}]
    laps.append({"distanceM": 1600, "timeS": 600})
    sync(client, [run_change("r1", laps=laps, distanceM=sum(l["distanceM"] for l in laps), movingS=sum(l["timeS"] for l in laps), avgHr=None)])
    runs = call(client, wtoken, "list_runs")[1]
    assert runs["total"] == 1 and runs["runs"][0]["id"] == "r1" and "plan_id" not in runs["runs"][0]
    assert call(client, wtoken, "list_runs", unplanned_only=True)[1]["total"] == 1 and call(client, wtoken, "list_runs", plan_id=pid)[1]["total"] == 0
    run = call(client, wtoken, "get_run", run_id="r1")[1]
    assert run["suggested_plan"]["plan_id"] == pid and "comparison" not in run          # an unplanned run gets a suggestion
    assert not any(k in json.dumps(run) for k in ("lat", "position"))
    # Attach, with a dry run first.
    assert call(client, wtoken, "attach_run_to_plan", run_id="r1", plan_id=pid, dry_run=True)[1]["written"] is False
    assert call(client, wtoken, "get_run", run_id="r1")[1].get("plan_id") is None
    assert call(client, wtoken, "attach_run_to_plan", run_id="r1", plan_id=pid)[1]["written"] is True
    run = call(client, wtoken, "get_run", run_id="r1")[1]
    assert run["plan_name"] == "Tuesday intervals" and run["comparison"]["headline"] == "on_target"
    assert len(run["comparison"]["steps"]) == 14
    # An existing link is never silently replaced; a completed plan is not given a second run by accident.
    err, text = call(client, wtoken, "attach_run_to_plan", run_id="r1", plan_id=other)
    assert err and "already linked" in text
    assert call(client, wtoken, "get_run", run_id="r1")[1]["plan_id"] == pid
    assert call(client, wtoken, "attach_run_to_plan", run_id="r1", plan_id=other, replace_existing=True)[1]["written"] is True
    assert call(client, wtoken, "detach_run_from_plan", run_id="r1")[1]["detached_from"] == other
    assert call(client, wtoken, "detach_run_from_plan", run_id="r1")[1]["written"] is False
    # The app sees the changes at its next sync, with a newer updatedAt than it had.
    assert "planId" not in by_kind(sync(client, []), "run")["r1"]["data"]


def test_deleting_a_plan_detaches_its_runs(client, wtoken):  # noqa: F811
    pid = call(client, wtoken, "create_run_plans", plans=[mcp_plan()])[1]["created"][0]["id"]
    login(client)
    sync(client, [run_change("r1", planId=pid)])
    err, text = call(client, wtoken, "delete_run_plan", plan_id=pid)
    assert err and "1" in text
    assert call(client, wtoken, "delete_run_plan", plan_id=pid, confirm=True)[1]["deleted"]["runs_linked"] == 1
    run = by_kind(sync(client, []), "run")["r1"]["data"]
    assert "planId" not in run and run["distanceM"] == 4400


def test_a_completed_plan_needs_an_explicit_second_attach(client, wtoken):  # noqa: F811
    pid = call(client, wtoken, "create_run_plans", plans=[mcp_plan()])[1]["created"][0]["id"]
    login(client)
    sync(client, [run_change("r1", planId=pid), run_change("r2", externalId="sha256:other")])
    err, text = call(client, wtoken, "attach_run_to_plan", run_id="r2", plan_id=pid)
    assert err and "already completed" in text
    assert call(client, wtoken, "attach_run_to_plan", run_id="r2", plan_id=pid, allow_completed=True)[1]["written"] is True
