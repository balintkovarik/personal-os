"""Run plans, plan-vs-actual, matching and the file parsers. Pure code: no database needed. Fixtures are synthetic."""

import json
from pathlib import Path

import pytest

from personal_os import runfiles, running
from personal_os.store import Invalid

FIX = Path(__file__).parent / "fixtures"


def step(type_="run", **kw):
    return {"type": type_, **kw}


def pace(fast, slow=None):
    return {"kind": "pace", "fastS": fast, "slowS": slow or fast}


EASY = {"name": "Easy 6 km", "kind": "easy", "date": "2026-03-03", "steps": [step(distanceM=6000, target=pace(370, 390))]}
INTERVALS = {"name": "6 x 400", "kind": "intervals", "date": "2026-03-03", "steps": [
    step("warmup", durationS=900), {"repeat": 6, "steps": [step(distanceM=400, target=pace(255, 265)), step("recovery", durationS=90)]}, step("cooldown", durationS=600)]}
SPRINTS = {"name": "Sprints", "kind": "sprints", "steps": [
    step("warmup", durationS=900), {"repeat": 8, "steps": [step(distanceM=60, target={"kind": "max"}), step("rest", durationS=90)]}, step("cooldown", durationS=600)]}
THRESHOLD = {"name": "3 x 8 min", "kind": "threshold", "steps": [
    step("warmup", durationS=900), {"repeat": 3, "steps": [step(durationS=480, target={"kind": "hr", "zone": 4}), step("recovery", durationS=120)]}, step("cooldown", durationS=600)]}


# --- Validation ----------------------------------------------------------------------------------

@pytest.mark.parametrize("plan", [EASY, INTERVALS, SPRINTS, THRESHOLD])
def test_the_required_examples_are_expressible(plan):
    doc = running.validate_plan(plan)
    assert doc["steps"] and doc["kind"] == plan["kind"]


def test_descriptions_read_like_a_coach():
    assert running.describe_steps(running.validate_plan(INTERVALS)["steps"]) == [
        "15 min warm-up", "6 x [400 m run at 4:15-4:25/km; 1:30 recovery]", "10 min cool-down"]
    assert running.describe_steps(running.validate_plan(EASY)["steps"]) == ["6 km run at 6:10-6:30/km"]
    assert "max effort" in running.describe_steps(running.validate_plan(SPRINTS)["steps"])[1]


@pytest.mark.parametrize("change,fragment", [
    ({"kind": "tempo"}, "kind"),
    ({"name": ""}, "name"),
    ({"date": "2026-02-30"}, "real date"),
    ({"date": "03/03/2026"}, "calendar date"),
    ({"steps": []}, "steps"),
    ({"steps": [step(durationS=60, distanceM=100)]}, "exactly one"),
    ({"steps": [step()]}, "exactly one"),
    ({"steps": [step(durationS=0)]}, "out of range"),
    ({"steps": [step(distanceM=5000, target=pace(100, 200))]}, "out of range"),          # faster than 2:00/km
    ({"steps": [step(distanceM=5000, target=pace(300, 1300))]}, "out of range"),         # slower than 20:00/km
    ({"steps": [step(distanceM=5000, target=pace(300, 280))]}, "must not be slower"),
    ({"steps": [step(distanceM=5000, target={"kind": "hr", "minBpm": 160, "maxBpm": 150})]}, "min <= max"),
    ({"steps": [step(distanceM=5000, target={"kind": "hr", "zone": 6})]}, "out of range"),
    ({"steps": [step(distanceM=5000, target={"kind": "rpe", "value": 11})]}, "out of range"),
    ({"steps": [step(distanceM=5000, target={"kind": "speed"})]}, "target.kind"),
    ({"steps": [{"repeat": 51, "steps": [step(distanceM=100)]}]}, "out of range"),
    ({"steps": [{"repeat": 1, "steps": [step(distanceM=100)]}]}, "out of range"),
    ({"steps": [{"repeat": 3, "steps": [{"repeat": 2, "steps": [step(distanceM=100)]}]}]}, "nested"),
    ({"steps": [{"repeat": 3, "steps": []}]}, "1 to"),
    ({"steps": [step(durationS=60)] * 31}, "1 to 30"),
    ({"steps": [{"repeat": 50, "steps": [step(durationS=60)] * 12}] * 2}, "once repeats"),
    ({"notes": "x" * 5001}, "notes"),
])
def test_invalid_plans_are_refused(change, fragment):
    with pytest.raises(Invalid) as e:
        running.validate_plan({**EASY, **change})
    assert fragment in str(e.value)


def test_validated_plans_drop_unknown_keys():
    doc = running.validate_plan({**EASY, "id": "x", "updatedAt": "2026-01-01T00:00:00Z", "latlon": [1, 2], "steps": [{**step(distanceM=1000), "route": [[1, 2]]}]})
    assert "latlon" not in doc and "route" not in doc["steps"][0] and "id" not in doc


def test_planned_totals():
    assert running.planned_totals(running.validate_plan(EASY)["steps"])["distanceM"] == 6000
    assert running.planned_totals(running.validate_plan(EASY)["steps"])["durationS"] == 2280  # 6 km at the 6:20 middle
    t = running.planned_totals(running.validate_plan(INTERVALS)["steps"])
    assert t["distanceM"] is None and t["durationS"] == 2664  # the untargeted warm-up has no known distance; every step has a known time


RUN = {"startedAt": "2026-03-03T07:00:00Z", "distanceM": 6000, "movingS": 2280, "source": "manual"}


def test_run_validation():
    doc = running.validate_run({**RUN, "avgHr": 150, "maxHr": 170, "laps": [{"distanceM": 1000, "timeS": 380, "track": [[1, 2]]}], "gps": [[1, 2]], "lat": 1.0})
    assert "gps" not in doc and "lat" not in doc and doc["laps"] == [{"distanceM": 1000.0, "timeS": 380.0}]
    for bad in ({"startedAt": "2026-03-03T07:00:00"}, {"distanceM": 0}, {"movingS": None}, {"source": "strava"}, {"avgHr": 300},
                {"avgHr": 180, "maxHr": 170}, {"movingS": 5000, "elapsedS": 4000}, {"laps": [{"distanceM": 1}]}):
        with pytest.raises(Invalid):
            running.validate_run({**RUN, **bad})


# --- Plan vs actual ----------------------------------------------------------------------------------

def plan(p):
    return {"id": "p1", **running.validate_plan(p)}


def test_compare_easy_run_statuses():
    p = plan(EASY)
    ok = running.compare(p, RUN)
    assert ok["headline"] == "on_target" and ok["pace"]["status"] == "on_target" and ok["distance"]["status"] == "on_target"
    fast = running.compare(p, {**RUN, "movingS": 1980})  # 5:30/km
    assert fast["pace"]["status"] == "faster" and fast["headline"] == "faster"
    slow = running.compare(p, {**RUN, "movingS": 2700})  # 7:30/km
    assert slow["pace"]["status"] == "slower" and slow["headline"] == "slower"
    short = running.compare(p, {**RUN, "distanceM": 4500, "movingS": 1710})  # same pace, shorter
    assert short["distance"]["status"] == "shorter" and short["headline"] == "shorter"
    assert short["distance"]["diffPct"] == -25.0


def test_compare_per_step_when_laps_line_up():
    p = plan(INTERVALS)
    laps = [{"distanceM": 2400, "timeS": 900}]
    for i in range(6):
        laps += [{"distanceM": 400, "timeS": 104 if i < 5 else 120}, {"distanceM": 200, "timeS": 90}]
    laps.append({"distanceM": 1600, "timeS": 600})
    run = {**RUN, "distanceM": sum(l["distanceM"] for l in laps), "movingS": sum(l["timeS"] for l in laps), "laps": laps}
    c = running.compare(p, run)
    statuses = [s["status"] for s in c["steps"]]
    assert len(statuses) == 14 and statuses[1] == "on_target"  # 104 s / 400 m is 4:20/km
    assert statuses[11] == "slower"  # the last fast rep, 5:00/km
    assert c["headline"] == "slower"
    # Laps that do not line up with the steps give totals only.
    assert running.compare(p, {**RUN, "laps": laps[:5]})["steps"] is None


def test_hr_zones_follow_max_hr_then_threshold():
    z2 = {"kind": "hr", "zone": 2}
    assert running.hr_bounds(z2, 190, None) == (114, 133)
    assert running.hr_bounds(z2, None, 170) == (145, 153)
    assert running.hr_bounds(z2, None, None) is None
    p = plan({"name": "z2", "kind": "easy", "steps": [step(distanceM=6000, target=z2)]})
    assert running.compare(p, {**RUN, "avgHr": 125}, 190)["hr"]["status"] == "on_target"
    assert running.compare(p, {**RUN, "avgHr": 150}, 190)["hr"]["status"] == "above"
    assert running.compare(p, {**RUN, "avgHr": 150})["hr"]["status"] == "unknown"


# --- Matching ----------------------------------------------------------------------------------------

def plans(*ps):
    return [{"id": f"p{i}", **running.validate_plan(p)} for i, p in enumerate(ps)]


def test_matching_uses_the_local_date_of_the_app_time_zone():
    ps = plans({**EASY, "date": "2026-03-04"})
    late = {**RUN, "startedAt": "2026-03-03T23:30:00Z"}  # 00:30 on the 4th in Budapest
    assert running.local_date(late["startedAt"], None) == "2026-03-04"
    assert running.propose_plan(late, ps, set())["planId"] == "p0"
    assert running.propose_plan(late, ps, set(), "UTC") is None           # same instant is the 3rd in UTC
    assert running.propose_plan(late, ps, set(), "Not/AZone")["planId"] == "p0"  # unknown zone falls back to the default


def test_matching_prefers_nearest_distance_and_skips_completed_plans():
    ps = plans({**EASY, "name": "short", "steps": [step(distanceM=4000, target=pace(370, 390))]}, EASY, {**EASY, "date": "2026-03-05"})
    assert running.propose_plan(RUN, ps, set())["planId"] == "p1"
    assert running.propose_plan(RUN, ps, {"p1"})["planId"] == "p0"      # already done: the next best
    assert running.propose_plan(RUN, ps, {"p0", "p1"}) is None          # nothing left that day: an unplanned run
    assert running.propose_plan(RUN, plans({**EASY, "date": None}), set()) is None  # templates never match


def test_matching_type_breaks_ties_when_laps_say_intervals():
    ps = plans({**EASY, "steps": [step(distanceM=4400, target=pace(370, 390))]}, {**INTERVALS})
    fit = runfiles.parse("intervals.fit", (FIX / "intervals.fit").read_bytes())
    assert running.looks_structured(fit) is True
    assert running.propose_plan(fit, ps, set())["planId"] == "p1"       # the steady plan has the closer distance but the wrong type
    steady = runfiles.parse("easy_run.gpx", (FIX / "easy_run.gpx").read_bytes())
    assert running.looks_structured(steady) is False


# --- Parsers (synthetic files) -----------------------------------------------------------------------

@pytest.mark.parametrize("name,source,laps", [("intervals.fit", "fit", 10), ("intervals.tcx", "tcx", 10), ("easy_run.gpx", "gpx", 4)])
def test_parsers_read_the_summary(name, source, laps):
    r = runfiles.parse(name, (FIX / name).read_bytes())
    assert r["source"] == source and r["startedAt"] == "2026-03-03T07:00:00Z" and len(r["laps"]) == laps
    assert r["externalId"].startswith("sha256:") and len(r["externalId"]) == 71
    assert r["avgHr"] and r["maxHr"] >= r["avgHr"]
    if name != "easy_run.gpx":
        assert r["distanceM"] == 4400 and r["movingS"] == 1646
        assert r["laps"][1] == {"distanceM": 400.0, "timeS": 104.0, "avgHr": 172}
    else:
        assert 3450 < r["distanceM"] < 3550  # computed from positions that are then dropped
        assert all(abs(l["timeS"] - 375) < 3 for l in r["laps"][:3])  # per-km splits


def test_parsed_runs_hold_no_coordinates():
    """Privacy: the summary of every format has no position anywhere, and the fake coordinates in the files do not survive."""
    for name in ("intervals.fit", "intervals.tcx", "easy_run.gpx"):
        r = runfiles.parse(name, (FIX / name).read_bytes())
        text = json.dumps(r)
        assert not any(k in text.lower() for k in ("lat", "lon", "position", "track", "coord"))
        for fake in ("12.34", "45.67", "-45.6", "12.3456"):
            assert fake not in text
        running.validate_run({**r, "startedAt": r["startedAt"]})  # and it is a valid run document


def test_same_file_same_id_and_other_file_other_id():
    a = runfiles.parse("a.fit", (FIX / "intervals.fit").read_bytes())
    b = runfiles.parse("renamed.fit", (FIX / "intervals.fit").read_bytes())
    c = runfiles.parse("c.tcx", (FIX / "intervals.tcx").read_bytes())
    assert a["externalId"] == b["externalId"] != c["externalId"]


XXE = b'<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><gpx><trk><name>&xxe;</name></trk></gpx>'
BOMB = (b'<?xml version="1.0"?><!DOCTYPE g [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><gpx><trk><name>&b;&b;</name></trk></gpx>')


@pytest.mark.parametrize("name,data,fragment", [
    ("x.gpx", XXE, "not allowed"),
    ("x.gpx", BOMB, "not allowed"),
    ("x.gpx", b"", "empty"),
    ("x.gpx", b"<gpx><trk>", "not valid XML"),
    ("x.xml", b"<html></html>", "neither GPX nor TCX"),
    ("x.gpx", b"<gpx xmlns='http://www.topografix.com/GPX/1/1'><trk><trkseg></trkseg></trk></gpx>", "no track points"),
    ("x.bin", b"\x00\x01\x02\x03" * 100, "Unknown file type"),
    ("x.fit", (FIX / "truncated.fit").read_bytes(), "damaged or cut off"),
    ("x.fit", (FIX / "intervals.fit").read_bytes()[:-3] + b"\x00\x00\x00", "damaged or cut off"),   # bad CRC
    ("x.gpx", b"<gpx>" + b"x" * (runfiles.MAX_BYTES + 1), "larger than"),
])
def test_hostile_or_broken_files_are_refused_cleanly(name, data, fragment):
    with pytest.raises(runfiles.ParseError) as e:
        runfiles.parse(name, data)
    assert fragment in str(e.value)


def test_a_cycling_activity_is_not_a_run():
    tcx = (FIX / "intervals.tcx").read_text().replace('Sport="Running"', 'Sport="Biking"')
    with pytest.raises(runfiles.ParseError, match="Biking"):
        runfiles.parse("b.tcx", tcx.encode())
