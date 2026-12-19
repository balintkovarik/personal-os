"""Run plans and run results: validation, plain-language descriptions, plan-vs-actual comparison and plan matching.

Units: metres, seconds, seconds per kilometre, bpm; timestamps UTC. Plan dates are local calendar dates.
The web app has the same rules in web/src/domain/running.ts; tests/test_running.py and web/tests/running.test.ts
check the same cases so the two stay in step.

Plan document (what the app and the server store; camelCase like every other synced record):
    {id, name, kind, date?: "YYYY-MM-DD", notes?, steps: [step | block], updatedAt}
    step  = {type, durationS | distanceM, target?, note?}
    block = {repeat: 2..50, steps: [step, ...]}            (one level only)
    target = {kind: "pace", fastS, slowS} | {kind: "hr", zone} | {kind: "hr", minBpm, maxBpm}
           | {kind: "rpe", value} | {kind: "max"}
Run document: {id, planId?, name?, startedAt, distanceM, movingS?, elapsedS?, avgHr?, maxHr?, elevationGainM?,
               laps?: [{distanceM, timeS, avgHr?}], source, externalId?, notes?, updatedAt}
No coordinates or tracks exist anywhere in these shapes.
"""

from __future__ import annotations

import math
import re
from datetime import date, datetime, timezone
from statistics import mean, pstdev
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .store import Invalid

PLAN_KINDS = ("easy", "long", "recovery", "intervals", "threshold", "sprints")
STEP_TYPES = ("warmup", "run", "recovery", "rest", "cooldown")
RUN_SOURCES = ("manual", "fit", "gpx", "tcx")
STRUCTURED = {"intervals", "threshold", "sprints"}

MAX_ITEMS = 30          # top-level steps and blocks
MAX_BLOCK_STEPS = 12
MAX_REPEAT = 50
MAX_EXPANDED = 400
PACE_RANGE = (120, 1200)        # 2:00 to 20:00 per km
DURATION_RANGE = (1, 86400)     # 1 s to 24 h
DISTANCE_RANGE = (1, 100000)    # 1 m to 100 km
MAX_LAPS = 500
DEFAULT_TZ = "Europe/Budapest"


def _r(x: float) -> int:
    """Round half up, like the web app (Python's round() rounds halves to even)."""
    return int(math.floor(x + 0.5))


# --- Formatting --------------------------------------------------------------------------------

def fmt_pace(s: float) -> str:
    s = _r(s)
    return f"{s // 60}:{s % 60:02d}"


def fmt_dur(s: float) -> str:
    s = _r(s)
    h, rest = divmod(s, 3600)
    m, sec = divmod(rest, 60)
    if h:
        return f"{h}:{m:02d}:{sec:02d}"
    if sec == 0:
        return f"{m} min"
    return f"{m}:{sec:02d}" if m else f"{sec} s"


def fmt_dist(m: float) -> str:
    return f"{m / 1000:.2f}".rstrip("0").rstrip(".") + " km" if m >= 1000 else f"{round(m)} m"


# --- Validation ---------------------------------------------------------------------------------

def _num(d: dict, key: str, lo: float, hi: float, where: str, integer: bool = False):
    v = d.get(key)
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise Invalid(f"{where}.{key} must be a number")
    if not lo <= v <= hi:
        raise Invalid(f"{where}.{key} {v} is out of range ({lo} to {hi})")
    return int(round(v)) if integer else round(float(v), 2)


def _text(d: dict, key: str, limit: int, where: str) -> str | None:
    v = d.get(key)
    if v is None or v == "":
        return None
    if not isinstance(v, str) or len(v) > limit:
        raise Invalid(f"{where}.{key} must be text up to {limit} characters")
    return v


def _target(t: Any, where: str) -> dict | None:
    if t is None:
        return None
    if not isinstance(t, dict):
        raise Invalid(f"{where}.target must be an object")
    kind = t.get("kind")
    if kind == "pace":
        fast = _num(t, "fastS", *PACE_RANGE, where=f"{where}.target", integer=True)
        slow = _num(t, "slowS", *PACE_RANGE, where=f"{where}.target", integer=True)
        if fast is None or slow is None:
            raise Invalid(f"{where}.target needs fastS and slowS (seconds per km; the same value twice for a single pace)")
        if fast > slow:
            raise Invalid(f"{where}.target: fastS ({fast}) must not be slower than slowS ({slow}); a smaller number is a faster pace")
        return {"kind": "pace", "fastS": fast, "slowS": slow}
    if kind == "hr":
        zone = _num(t, "zone", 1, 5, f"{where}.target", integer=True)
        lo = _num(t, "minBpm", 30, 250, f"{where}.target", integer=True)
        hi = _num(t, "maxBpm", 30, 250, f"{where}.target", integer=True)
        if zone is not None:
            return {"kind": "hr", "zone": zone}
        if lo is None or hi is None or lo > hi:
            raise Invalid(f"{where}.target hr needs a zone (1-5) or minBpm and maxBpm with min <= max")
        return {"kind": "hr", "minBpm": lo, "maxBpm": hi}
    if kind == "rpe":
        v = _num(t, "value", 1, 10, f"{where}.target")
        if v is None:
            raise Invalid(f"{where}.target rpe needs a value from 1 to 10")
        return {"kind": "rpe", "value": v}
    if kind == "max":
        return {"kind": "max"}
    raise Invalid(f"{where}.target.kind must be pace, hr, rpe or max")


def _step(s: Any, where: str) -> dict:
    if not isinstance(s, dict):
        raise Invalid(f"{where} must be an object")
    if s.get("type") not in STEP_TYPES:
        raise Invalid(f"{where}.type must be one of {', '.join(STEP_TYPES)}")
    dur = _num(s, "durationS", *DURATION_RANGE, where=where, integer=True)
    dist = _num(s, "distanceM", *DISTANCE_RANGE, where=where)
    if (dur is None) == (dist is None):
        raise Invalid(f"{where} needs exactly one of durationS (seconds) or distanceM (metres)")
    out: dict = {"type": s["type"]}
    if dur is not None:
        out["durationS"] = dur
    else:
        out["distanceM"] = dist
    target = _target(s.get("target"), where)
    if target:
        out["target"] = target
    note = _text(s, "note", 500, where)
    if note:
        out["note"] = note
    return out


def expand(steps: list[dict]) -> list[dict]:
    """Every step in running order, repeat blocks written out."""
    out: list[dict] = []
    for item in steps:
        if "repeat" in item:
            for _ in range(item["repeat"]):
                out.extend(item["steps"])
        else:
            out.append(item)
    return out


def validate_steps(steps: Any, where: str = "steps") -> list[dict]:
    if not isinstance(steps, list) or not 1 <= len(steps) <= MAX_ITEMS:
        raise Invalid(f"{where} must be a list of 1 to {MAX_ITEMS} steps or repeat blocks")
    out: list[dict] = []
    for i, item in enumerate(steps):
        w = f"{where}[{i}]"
        if isinstance(item, dict) and "repeat" in item:
            n = _num(item, "repeat", 2, MAX_REPEAT, w, integer=True)
            inner = item.get("steps")
            if not isinstance(inner, list) or not 1 <= len(inner) <= MAX_BLOCK_STEPS:
                raise Invalid(f"{w}.steps must hold 1 to {MAX_BLOCK_STEPS} steps")
            if any(isinstance(x, dict) and "repeat" in x for x in inner):
                raise Invalid(f"{w}: repeat blocks cannot be nested (one level only)")
            out.append({"repeat": n, "steps": [_step(x, f"{w}.steps[{j}]") for j, x in enumerate(inner)]})
        else:
            out.append(_step(item, w))
    if len(expand(out)) > MAX_EXPANDED:
        raise Invalid(f"{where}: more than {MAX_EXPANDED} steps once repeats are written out")
    return out


def validate_plan(data: dict) -> dict:
    """The plan document to store (without id and updatedAt). Raises Invalid with a message that says where."""
    name = _text(data, "name", 200, "plan")
    if not name:
        raise Invalid("plan.name is required")
    if data.get("kind") not in PLAN_KINDS:
        raise Invalid(f"plan.kind must be one of {', '.join(PLAN_KINDS)}")
    out: dict = {"name": name, "kind": data["kind"]}
    d = data.get("date")
    if d not in (None, ""):
        if not isinstance(d, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", d):
            raise Invalid("plan.date must be a calendar date like 2026-03-01")
        try:
            parsed = date.fromisoformat(d)
        except ValueError:
            raise Invalid("plan.date is not a real date") from None
        if not 2000 <= parsed.year <= 2100:
            raise Invalid("plan.date must be between 2000 and 2100")
        out["date"] = d
    notes = _text(data, "notes", 5000, "plan")
    if notes:
        out["notes"] = notes
    out["steps"] = validate_steps(data.get("steps"))
    return out


def _iso_time(value: Any, field: str) -> datetime:
    if not isinstance(value, str):
        raise Invalid(f"{field} must be an ISO timestamp")
    try:
        ts = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as e:
        raise Invalid(f"{field}: {e}") from None
    if ts.tzinfo is None:
        raise Invalid(f"{field} must include a time zone")
    return ts.astimezone(timezone.utc)


def validate_run(data: dict) -> dict:
    """The run document to store (without id and updatedAt). Unknown keys are dropped, so nothing like a track can sneak in."""
    started = _iso_time(data.get("startedAt"), "startedAt")
    if not 2000 <= started.year <= 2100:
        raise Invalid("startedAt must be between 2000 and 2100")
    out: dict = {"startedAt": started.isoformat(timespec="seconds").replace("+00:00", "Z")}
    dist = _num(data, "distanceM", 1, 1_000_000, "run")
    if dist is None:
        raise Invalid("run.distanceM is required (metres)")
    out["distanceM"] = dist
    moving = _num(data, "movingS", 1, 7 * 86400, "run", integer=True)
    elapsed = _num(data, "elapsedS", 1, 7 * 86400, "run", integer=True)
    if moving is None and elapsed is None:
        raise Invalid("run needs movingS or elapsedS (seconds)")
    if moving and elapsed and moving > elapsed + 1:
        raise Invalid("run.movingS cannot be longer than elapsedS")
    for key, val in (("movingS", moving), ("elapsedS", elapsed)):
        if val is not None:
            out[key] = val
    for key, lo, hi in (("avgHr", 30, 250), ("maxHr", 30, 250)):
        v = _num(data, key, lo, hi, "run", integer=True)
        if v is not None:
            out[key] = v
    if out.get("avgHr") and out.get("maxHr") and out["avgHr"] > out["maxHr"]:
        raise Invalid("run.avgHr cannot be higher than maxHr")
    gain = _num(data, "elevationGainM", 0, 20000, "run")
    if gain is not None:
        out["elevationGainM"] = gain
    laps = data.get("laps")
    if laps is not None:
        if not isinstance(laps, list) or len(laps) > MAX_LAPS:
            raise Invalid(f"run.laps must be a list of up to {MAX_LAPS} laps")
        clean = []
        for i, lap in enumerate(laps):
            if not isinstance(lap, dict):
                raise Invalid(f"run.laps[{i}] must be an object")
            item = {"distanceM": _num(lap, "distanceM", 0, 1_000_000, f"run.laps[{i}]"), "timeS": _num(lap, "timeS", 0, 7 * 86400, f"run.laps[{i}]")}
            if item["distanceM"] is None or item["timeS"] is None:
                raise Invalid(f"run.laps[{i}] needs distanceM and timeS")
            hr = _num(lap, "avgHr", 30, 250, f"run.laps[{i}]", integer=True)
            if hr is not None:
                item["avgHr"] = hr
            clean.append(item)
        if clean:
            out["laps"] = clean
    if data.get("source") not in RUN_SOURCES:
        raise Invalid(f"run.source must be one of {', '.join(RUN_SOURCES)}")
    out["source"] = data["source"]
    for key, limit in (("name", 200), ("notes", 5000), ("externalId", 200), ("planId", 200)):
        v = _text(data, key, limit, "run")
        if v:
            out[key] = v
    return out


# --- Plain-language descriptions -----------------------------------------------------------------

def describe_target(t: dict | None) -> str:
    if not t:
        return ""
    if t["kind"] == "pace":
        return f"{fmt_pace(t['fastS'])}/km" if t["fastS"] == t["slowS"] else f"{fmt_pace(t['fastS'])}-{fmt_pace(t['slowS'])}/km"
    if t["kind"] == "hr":
        return f"HR zone {t['zone']}" if "zone" in t else f"HR {t['minBpm']}-{t['maxBpm']} bpm"
    if t["kind"] == "rpe":
        return f"RPE {t['value']:g}"
    return "max effort"


def describe_step(s: dict) -> str:
    length = fmt_dist(s["distanceM"]) if "distanceM" in s else fmt_dur(s["durationS"])
    label = {"warmup": "warm-up", "cooldown": "cool-down"}.get(s["type"], s["type"])
    tgt = describe_target(s.get("target"))
    return f"{length} {label}" + (f" at {tgt}" if tgt else "") + (f" ({s['note']})" if s.get("note") else "")


def describe_steps(steps: list[dict]) -> list[str]:
    return [f"{i['repeat']} x [" + "; ".join(describe_step(x) for x in i["steps"]) + "]" if "repeat" in i else describe_step(i) for i in steps]


def planned_totals(steps: list[dict]) -> dict:
    """Planned duration and distance. A step with a pace target is converted at the middle of its range; a step
    with neither pace nor the other measure adds nothing, and `complete` says whether any such step was left out."""
    dist = dur = 0.0
    complete_d = complete_t = True
    for s in expand(steps):
        t = s.get("target")
        pace = (t["fastS"] + t["slowS"]) / 2 if t and t["kind"] == "pace" else None
        if "distanceM" in s:
            dist += s["distanceM"]
            if pace:
                dur += s["distanceM"] / 1000 * pace
            else:
                complete_t = False
        else:
            dur += s["durationS"]
            if pace:
                dist += s["durationS"] / pace * 1000
            else:
                complete_d = False
    return {"durationS": _r(dur) if complete_t else None, "distanceM": _r(dist) if complete_d else None,
            "durationKnown": complete_t, "distanceKnown": complete_d,
            "estimated": True}


# --- Plan vs actual -----------------------------------------------------------------------------

DIST_TOL = 0.05
TIME_TOL = 0.05
PACE_SLACK = 3  # seconds per km either side of a range still counts as on target


def run_time(run: dict) -> int | None:
    return run.get("movingS") or run.get("elapsedS")


def actual_pace(run: dict) -> float | None:
    t = run_time(run)
    return t / (run["distanceM"] / 1000) if t and run["distanceM"] else None


def hr_bounds(target: dict, max_hr: int | None, threshold_hr: int | None) -> tuple[int, int] | None:
    """Heart-rate range of a target. Zones: five zones as a share of max heart rate (50-60-70-80-90-100 %); without a max
    heart rate but with a threshold heart rate, five zones as a share of the threshold (below 85, 85-89, 90-94, 95-99, 100+ %)."""
    if "minBpm" in target:
        return target["minBpm"], target["maxBpm"]
    z = target["zone"]
    if max_hr:
        edges = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0]
        return _r(max_hr * edges[z - 1]), _r(max_hr * edges[z])
    if threshold_hr:
        edges = [0.65, 0.85, 0.90, 0.95, 1.00, 1.06]
        return _r(threshold_hr * edges[z - 1]), _r(threshold_hr * edges[z])
    return None


def _pace_status(pace: float, t: dict) -> str:
    if pace < t["fastS"] - PACE_SLACK:
        return "faster"
    if pace > t["slowS"] + PACE_SLACK:
        return "slower"
    return "on_target"


def _step_status(step: dict, lap: dict, max_hr: int | None, threshold_hr: int | None) -> tuple[str, str]:
    """(status, what it was judged on) for one step against the lap that was run for it."""
    t = step.get("target")
    lap_pace = lap["timeS"] / (lap["distanceM"] / 1000) if lap["distanceM"] > 0 and lap["timeS"] else None
    if t and t["kind"] == "pace" and lap_pace:
        return _pace_status(lap_pace, t), "pace"
    if t and t["kind"] == "hr" and lap.get("avgHr"):
        b = hr_bounds(t, max_hr, threshold_hr)
        if b:
            return ("below" if lap["avgHr"] < b[0] else "above" if lap["avgHr"] > b[1] else "on_target"), "heart rate"
    if "distanceM" in step and lap["distanceM"]:
        d = lap["distanceM"] / step["distanceM"] - 1
        return ("on_target" if abs(d) <= 0.1 else "longer" if d > 0 else "shorter"), "distance"
    if "durationS" in step and lap["timeS"]:
        d = lap["timeS"] / step["durationS"] - 1
        return ("on_target" if abs(d) <= 0.1 else "longer" if d > 0 else "shorter"), "time"
    return "no_target", ""


def compare(plan: dict, run: dict, max_hr: int | None = None, threshold_hr: int | None = None) -> dict:
    """Plan vs actual. Statuses: on_target, faster, slower, shorter, longer (and above/below for heart rate)."""
    steps = plan["steps"]
    totals = planned_totals(steps)
    flat = expand(steps)
    actual_t = run_time(run)
    out: dict[str, Any] = {}

    # Distance
    pd = totals["distanceM"]
    if pd:
        diff = run["distanceM"] / pd - 1
        out["distance"] = {"plannedM": pd, "actualM": run["distanceM"], "diffPct": round(diff * 100, 1),
                           "status": "on_target" if abs(diff) <= DIST_TOL else "longer" if diff > 0 else "shorter"}
    else:
        out["distance"] = {"plannedM": None, "actualM": run["distanceM"], "status": "unknown"}

    # Time
    pt = totals["durationS"]
    if pt and actual_t:
        diff = actual_t / pt - 1
        out["time"] = {"plannedS": pt, "actualS": actual_t, "diffPct": round(diff * 100, 1),
                       "status": "on_target" if abs(diff) <= TIME_TOL else "slower" if diff > 0 else "faster"}
    else:
        out["time"] = {"plannedS": pt, "actualS": actual_t, "status": "unknown"}

    # Pace: only for steady plans, where every step is a running step sharing one pace range (easy, long, recovery runs).
    pace_targets = {(s["target"]["fastS"], s["target"]["slowS"]) for s in flat if s["type"] == "run" and s.get("target", {}).get("kind") == "pace"}
    run_steps = [s for s in flat if s["type"] == "run"]
    ap = actual_pace(run)
    if len(pace_targets) == 1 and len(run_steps) == len(flat) and all(s.get("target", {}).get("kind") == "pace" for s in run_steps) and ap:
        fast, slow = next(iter(pace_targets))
        out["pace"] = {"plannedFastS": fast, "plannedSlowS": slow, "actualS": _r(ap),
                       "status": _pace_status(ap, {"fastS": fast, "slowS": slow})}
    else:
        out["pace"] = {"actualS": _r(ap) if ap else None, "status": "unknown"}

    # Heart rate: a single heart-rate target shared by the running steps.
    hr_targets = [s["target"] for s in run_steps if s.get("target", {}).get("kind") == "hr"]
    hr: dict[str, Any] = {"avg": run.get("avgHr"), "max": run.get("maxHr"), "status": "unknown"}
    if hr_targets and len(hr_targets) == len(run_steps) and run.get("avgHr"):
        bounds = {hr_bounds(t, max_hr, threshold_hr) for t in hr_targets}
        if len(bounds) == 1 and None not in bounds:
            lo, hi = next(iter(bounds))
            hr.update({"targetMin": lo, "targetMax": hi, "status": "below" if run["avgHr"] < lo else "above" if run["avgHr"] > hi else "on_target"})
    out["hr"] = hr

    # Per step, when the laps line up with the steps one to one.
    laps = run.get("laps") or []
    if laps and len(laps) == len(flat):
        out["steps"] = [{"index": i, "step": describe_step(s), "lap": lap, "status": (r := _step_status(s, lap, max_hr, threshold_hr))[0], "judgedOn": r[1]}
                        for i, (s, lap) in enumerate(zip(flat, laps))]
    else:
        out["steps"] = None

    # Headline: one simple word.
    dist_s = out["distance"]["status"]
    speed_s = out["pace"]["status"] if out["pace"]["status"] != "unknown" else out["time"]["status"]
    if out["steps"]:
        judged = [x["status"] for x in out["steps"] if x["status"] != "no_target"]
        off = [x for x in judged if x != "on_target"]
        speed_s = "on_target" if not off else (off[0] if len(set(off)) == 1 else "mixed")
        if speed_s in ("longer", "shorter", "above", "below"):
            dist_s = dist_s if dist_s != "unknown" else speed_s
    known = [x for x in (dist_s, speed_s) if x != "unknown"]
    if not known and hr["status"] == "unknown":
        headline = "no_target"
    elif all(x == "on_target" for x in known) and hr["status"] in ("unknown", "on_target"):
        headline = "on_target"
    elif dist_s in ("unknown", "on_target") and speed_s not in ("unknown", "on_target"):
        headline = speed_s
    elif speed_s in ("unknown", "on_target") and dist_s not in ("unknown", "on_target"):
        headline = dist_s
    elif not known:
        headline = hr["status"]
    else:
        headline = "mixed"
    out["headline"] = headline
    return out


# --- Matching -----------------------------------------------------------------------------------

def zone(tz_name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(tz_name or DEFAULT_TZ)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo(DEFAULT_TZ)


def local_date(started_at: str, tz_name: str | None) -> str:
    return datetime.fromisoformat(started_at.replace("Z", "+00:00")).astimezone(zone(tz_name)).date().isoformat()


def looks_structured(run: dict) -> bool | None:
    """Whether the laps vary enough in pace to be intervals. None when there are too few laps to tell."""
    paces = [l["timeS"] / (l["distanceM"] / 1000) for l in run.get("laps") or [] if l["distanceM"] >= 50 and l["timeS"] > 0]
    if len(paces) < 4:
        return None
    return pstdev(paces) / mean(paces) > 0.12


def propose_plan(run: dict, plans: list[dict], linked_plan_ids: set[str], tz_name: str | None = None) -> dict | None:
    """The plan a run most likely belongs to: planned for the run's local date, not already done by another run, and the
    closest in distance (or duration when the plan has no known distance). A plan whose type clearly disagrees with the run
    (steady plan, laps that vary like intervals, or the reverse) ranks after one that agrees. None when nothing fits."""
    day = local_date(run["startedAt"], tz_name)
    structured = looks_structured(run)
    ranked = []
    for p in plans:
        if p.get("date") != day or p["id"] in linked_plan_ids:
            continue
        totals = planned_totals(p["steps"])
        if totals["distanceM"]:
            gap = abs(run["distanceM"] / totals["distanceM"] - 1)
        elif totals["durationS"] and run_time(run):
            gap = abs(run_time(run) / totals["durationS"] - 1)
        else:
            gap = 1.0
        clash = structured is not None and (p["kind"] in STRUCTURED) != structured
        ranked.append((clash, gap, p["name"], p))
    if not ranked:
        return None
    ranked.sort(key=lambda r: r[:3])
    best = ranked[0][3]
    return {"planId": best["id"], "name": best["name"], "others": [r[3]["id"] for r in ranked[1:]]}
