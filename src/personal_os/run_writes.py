"""Run plans and runs behind the MCP tools: input models, reads and validated writes.

Plans are built exactly as the web app builds them (running.py shapes) and stored through store.apply_change, the same
code /api/sync uses (source app, fresh updatedAt, tombstones, the sync advisory lock), so a plan made by Claude looks
the same as one made in the app. Everything is validated first; a problem rejects the whole call and writes nothing.
Runs themselves are not created here (they come from file upload or manual entry in the app); Claude can read them
and attach them to or detach them from plans.
"""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from typing import Any, Literal

import psycopg
from pydantic import BaseModel, ConfigDict, Field

from . import running, store
from .store import Invalid
from .writes import Rejected, _begin, _now, _raise, _stamp, new_uid

MAX_PLANS_PER_CALL = 25


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


# --- Input models (these become the tools' JSON schemas) ----------------------------------------------------

class TargetIn(_Strict):
    kind: Literal["pace", "hr", "rpe", "max"] = Field(description="pace (a range in seconds per km), hr (zone 1-5 or a bpm range), rpe (1-10) or max (all-out effort).")
    pace_fast_s_per_km: int | None = Field(None, ge=120, le=1200, description="For kind=pace: the FAST end of the range in seconds per km (smaller number). 4:20/km = 260.")
    pace_slow_s_per_km: int | None = Field(None, ge=120, le=1200, description="For kind=pace: the SLOW end in seconds per km. Same value as the fast end for a single pace. 4:30/km = 270.")
    hr_zone: int | None = Field(None, ge=1, le=5, description="For kind=hr: heart-rate zone 1-5 (the app turns it into bpm from the user's max or threshold heart rate).")
    hr_min_bpm: int | None = Field(None, ge=30, le=250, description="For kind=hr without a zone: lower bpm.")
    hr_max_bpm: int | None = Field(None, ge=30, le=250, description="For kind=hr without a zone: upper bpm.")
    rpe: float | None = Field(None, ge=1, le=10, description="For kind=rpe: perceived effort 1-10.")


class StepIn(_Strict):
    type: Literal["warmup", "run", "recovery", "rest", "cooldown"] = Field(description="warmup, run (the work), recovery (easy jog between reps), rest (walk or stand), cooldown.")
    duration_s: int | None = Field(None, ge=1, le=86400, description="Length in seconds. Give this OR distance_m, never both.")
    distance_m: float | None = Field(None, ge=1, le=100000, description="Length in metres. Give this OR duration_s, never both.")
    target: TargetIn | None = Field(None, description="What to aim for. Leave out for an untargeted step.")
    note: str | None = Field(None, max_length=500)


class RepeatIn(_Strict):
    repeat: int = Field(ge=2, le=running.MAX_REPEAT, description="How many times to do the steps inside.")
    steps: list[StepIn] = Field(min_length=1, max_length=running.MAX_BLOCK_STEPS, description="The steps of one repetition, e.g. the fast run then the jog. No nesting.")


class RunPlanBody(_Strict):
    name: str = Field(min_length=1, max_length=200, description="e.g. 'Tuesday intervals: 6 x 400 m'.")
    kind: Literal["easy", "long", "recovery", "intervals", "threshold", "sprints"]
    date: str | None = Field(None, max_length=10, description="The planned local calendar date, YYYY-MM-DD. Leave out for an undated template.")
    notes: str | None = Field(None, max_length=5000)
    steps: list[StepIn | RepeatIn] = Field(min_length=1, max_length=running.MAX_ITEMS, description="Steps in running order; use a repeat block for repeated work.")


class RunPlanIn(RunPlanBody):
    key: str | None = Field(None, max_length=100, description="Your own stable label for this plan (e.g. 'week2-tue'); re-sending the same key never creates a second plan.")


def _target_doc(t: dict | None) -> dict | None:
    if not t:
        return None
    k = t["kind"]
    if k == "pace":
        return {"kind": "pace", "fastS": t.get("pace_fast_s_per_km"), "slowS": t.get("pace_slow_s_per_km")}
    if k == "hr":
        return {"kind": "hr", "zone": t["hr_zone"]} if t.get("hr_zone") else {"kind": "hr", "minBpm": t.get("hr_min_bpm"), "maxBpm": t.get("hr_max_bpm")}
    if k == "rpe":
        return {"kind": "rpe", "value": t.get("rpe")}
    return {"kind": "max"}


def _step_doc(s: dict) -> dict:
    out: dict[str, Any] = {"type": s["type"], "durationS": s.get("duration_s"), "distanceM": s.get("distance_m"), "target": _target_doc(s.get("target")), "note": s.get("note")}
    return {k: v for k, v in out.items() if v is not None}


def spec_to_doc(spec: dict) -> dict:
    """Tool input (snake_case) to the plan shape the app uses (camelCase)."""
    steps = [{"repeat": i["repeat"], "steps": [_step_doc(x) for x in i["steps"]]} if "repeat" in i else _step_doc(i) for i in spec["steps"]]
    return {"name": spec["name"], "kind": spec["kind"], "date": spec.get("date"), "notes": spec.get("notes"), "steps": steps}


# --- Reading ------------------------------------------------------------------------------------------------

def _settings(conn: psycopg.Connection) -> dict:
    row = conn.execute("select doc from app_settings where id = 'settings' and deleted_at is null").fetchone()
    return row[0] if row else {}


def _plan_view(p: dict, done_by: dict[str, str]) -> dict:
    totals = running.planned_totals(p["steps"])
    out = {"id": p["id"], "name": p["name"], "kind": p["kind"], "date": p.get("date"), "notes": p.get("notes"),
           "steps": running.describe_steps(p["steps"]),
           "planned_distance_m": totals["distanceM"], "planned_duration_s": totals["durationS"],
           "totals_note": "Estimated from the steps; a step with no pace target adds only its own measure.",
           "completed_by_run": done_by.get(p["id"])}
    return {k: v for k, v in out.items() if v is not None}


def _links(conn: psycopg.Connection) -> dict[str, str]:
    return {pl: u for u, pl in conn.execute("select uid, plan_uid from runs where plan_uid is not null and deleted_at is null")}


def list_run_plans(conn, since: date | None, until: date | None, kind: str | None, templates_only: bool, limit: int, offset: int) -> dict:
    plans = store.read_run_plans(conn)
    done = _links(conn)
    sel = []
    for p in plans:
        d = p.get("date")
        if templates_only and d:
            continue
        if not templates_only and (since or until) and not d:
            continue
        if d and ((since and d < since.isoformat()) or (until and d > until.isoformat())):
            continue
        if kind and p["kind"] != kind:
            continue
        sel.append(p)
    page = sel[offset:offset + limit]
    return {"plans": [_plan_view(p, done) for p in page], "total": len(sel), "limit": limit, "offset": offset,
            "note": "Dates are local calendar dates; undated plans are templates. Pace is seconds per km in the data and shown as m:ss/km in `steps`."}


def _plan(conn, plan_id: str) -> dict:
    for p in store.read_run_plans(conn):
        if p["id"] == plan_id:
            return p
    raise Rejected([{"where": "plan_id", "error": f"No run plan with id '{plan_id}'. Use list_run_plans to find ids."}])


def get_run_plan(conn, plan_id: str) -> dict:
    p = _plan(conn, plan_id)
    done = _links(conn)
    return {**_plan_view(p, done), "raw_steps": p["steps"]}


def _run_view(r: dict, plans: dict[str, dict]) -> dict:
    pace = running.actual_pace(r)
    out = {"id": r["id"], "started_at": r["startedAt"], "name": r.get("name"), "distance_m": r["distanceM"], "moving_s": r.get("movingS"),
           "elapsed_s": r.get("elapsedS"), "avg_pace_s_per_km": round(pace) if pace else None, "avg_hr": r.get("avgHr"), "max_hr": r.get("maxHr"),
           "elevation_gain_m": r.get("elevationGainM"), "source": r["source"], "notes": r.get("notes"),
           "plan_id": r.get("planId"), "plan_name": plans[r["planId"]]["name"] if r.get("planId") in plans else None}
    return {k: v for k, v in out.items() if v is not None}


def list_runs(conn, since: datetime | None, until: datetime | None, plan_id: str | None, unplanned_only: bool, limit: int, offset: int) -> dict:
    plans = {p["id"]: p for p in store.read_run_plans(conn)}
    runs = [r for r in store.read_runs(conn)
            if (not since or r["startedAt"] >= store.iso(since)) and (not until or r["startedAt"] < store.iso(until))
            and (not plan_id or r.get("planId") == plan_id) and (not unplanned_only or not r.get("planId"))]
    return {"runs": [_run_view(r, plans) for r in runs[offset:offset + limit]], "total": len(runs), "limit": limit, "offset": offset,
            "note": "Newest first. Runs hold a summary only: no route or GPS positions are stored."}


def get_run(conn, run_id: str) -> dict:
    runs = {r["id"]: r for r in store.read_runs(conn)}
    if run_id not in runs:
        raise Rejected([{"where": "run_id", "error": f"No run with id '{run_id}'. Use list_runs to find ids."}])
    r = runs[run_id]
    plans = {p["id"]: p for p in store.read_run_plans(conn)}
    s = _settings(conn)
    out: dict[str, Any] = {**_run_view(r, plans), "laps": r.get("laps")}
    if r.get("planId") in plans:
        out["plan"] = _plan_view(plans[r["planId"]], _links(conn))
        out["comparison"] = running.compare(plans[r["planId"]], r, s.get("maxHr"), s.get("thresholdHr"))
    elif not r.get("planId"):
        linked = set(_links(conn))
        m = running.propose_plan(r, list(plans.values()), linked, s.get("timeZone"))
        out["suggested_plan"] = {"plan_id": m["planId"], "name": m["name"], "to_attach": "call attach_run_to_plan"} if m else None
    return out


# --- Writing ------------------------------------------------------------------------------------------------

def _build(spec: dict, plan_id: str, path: str, errors: list) -> dict | None:
    try:
        doc = running.validate_plan(spec_to_doc(spec))
    except Invalid as e:
        errors.append({"where": path, "error": str(e)})
        return None
    return {"id": plan_id, **doc}


def _signature(doc: dict) -> tuple:
    return (doc["name"].casefold(), doc["kind"], doc.get("date"), json.dumps(doc["steps"], sort_keys=True))


def _summary(doc: dict) -> dict:
    t = running.planned_totals(doc["steps"])
    return {"id": doc["id"], "name": doc["name"], "kind": doc["kind"], "date": doc.get("date"), "steps": running.describe_steps(doc["steps"]),
            "planned_distance_m": t["distanceM"], "planned_duration_s": t["durationS"]}


def _stamped(doc: dict, now: datetime) -> dict:
    return {**doc, "updatedAt": _stamp(now)}


def _put(conn, doc: dict, now: datetime) -> None:
    if store.apply_change(conn, {"kind": "runPlan", "id": doc["id"], "deleted": False, "data": _stamped(doc, now)}) != "applied":
        raise Rejected([{"where": "runPlan", "error": "the server holds a newer version of this plan; try again"}])


def create_run_plans(conn, specs: list[dict], dry_run: bool, allow_duplicate: bool) -> dict:
    if not 1 <= len(specs) <= MAX_PLANS_PER_CALL:
        raise Rejected([{"where": "plans", "error": f"send 1 to {MAX_PLANS_PER_CALL} plans per call"}])
    now = _now()
    with conn.transaction():
        _begin(conn, dry_run)
        errors: list[dict] = []
        built, keys = [], {}
        for i, spec in enumerate(specs):
            key = spec.get("key")
            if key:
                if key in keys:
                    errors.append({"where": f"plans[{i}].key", "error": f"key '{key}' is used twice in this call"})
                keys[key] = i
            b = _build(spec, new_uid("runPlan", key), f"plans[{i}]", errors)
            if b:
                built.append((i, b))
        _raise(errors)
        existing = {u: d is not None for u, d in conn.execute("select uid, deleted_at from run_plans where uid = any(%s)", ([b["id"] for _, b in built],))}
        live = {_signature({"name": p["name"], "kind": p["kind"], "date": p.get("date"), "steps": p["steps"]}): p["id"] for p in store.read_run_plans(conn)}
        created, skipped, batch = [], [], {}
        for i, doc in built:
            if doc["id"] in existing:
                if existing[doc["id"]]:
                    errors.append({"where": f"plans[{i}].key", "error": "this key belonged to a plan that was deleted; use a new key"})
                else:
                    skipped.append({"index": i, "reason": "key already used: this plan was created before", "existing_id": doc["id"]})
                continue
            sig = _signature(doc)
            if not allow_duplicate and (sig in live or sig in batch):
                skipped.append({"index": i, "reason": "an identical plan (name, type, date, steps) exists; pass allow_duplicate=true to add it anyway",
                                "existing_id": live.get(sig) or batch[sig]})
                continue
            batch[sig] = doc["id"]
            created.append((i, doc))
        _raise(errors)
        if not dry_run:
            for _, doc in created:
                _put(conn, doc, now)
    return {"dry_run": dry_run, "written": not dry_run and bool(created), "created": [{"index": i, **_summary(d)} for i, d in created],
            "skipped": skipped, "totals": {"plans": len(created)},
            "next": "Dry run only: nothing was written. Show this to the user and, once confirmed, call again with dry_run=false." if dry_run
                    else "Written. The web app shows these plans at its next sync."}


def update_run_plan(conn, plan_id: str, spec: dict, dry_run: bool) -> dict:
    now = _now()
    with conn.transaction():
        _begin(conn, dry_run)
        old = _plan(conn, plan_id)
        errors: list[dict] = []
        doc = _build(spec, plan_id, "plan", errors)
        _raise(errors)
        if not dry_run:
            _put(conn, doc, now)
    return {"dry_run": dry_run, "written": not dry_run, "replaced": _summary(old), "new": _summary(doc),
            "next": "Dry run only: nothing was written." if dry_run else "Replaced. The web app shows the change at its next sync."}


def delete_run_plan(conn, plan_id: str, confirm: bool) -> dict:
    now = _now()
    with conn.transaction():
        _begin(conn, False)
        plan = _plan(conn, plan_id)
        linked = [r for r in store.read_runs(conn) if r.get("planId") == plan_id]
        info = {"id": plan_id, "name": plan["name"], "date": plan.get("date"), "runs_linked": len(linked)}
        if not confirm:
            raise Rejected([{"where": "confirm", "error": "Not deleted. Tell the user what would be deleted (runs linked to it keep their data and become unplanned), "
                             "and only after they agree call again with confirm=true.", "would_delete": info}])
        for r in linked:
            detached = {k: v for k, v in r.items() if k != "planId"}
            store.apply_change(conn, {"kind": "run", "id": r["id"], "deleted": False, "data": _stamped(detached, now)})
        store.apply_change(conn, {"kind": "runPlan", "id": plan_id, "deleted": True})
    return {"deleted": info}


def _run(conn, run_id: str) -> dict:
    for r in store.read_runs(conn):
        if r["id"] == run_id:
            return r
    raise Rejected([{"where": "run_id", "error": f"No run with id '{run_id}'. Use list_runs to find ids."}])


def attach_run_to_plan(conn, run_id: str, plan_id: str, replace_existing: bool, allow_completed: bool, dry_run: bool) -> dict:
    now = _now()
    with conn.transaction():
        _begin(conn, dry_run)
        run, plan = _run(conn, run_id), _plan(conn, plan_id)
        if run.get("planId") == plan_id:
            return {"dry_run": dry_run, "written": False, "note": "Already attached to this plan."}
        if run.get("planId") and not replace_existing:
            old = next((p["name"] for p in store.read_run_plans(conn) if p["id"] == run["planId"]), run["planId"])
            raise Rejected([{"where": "run_id", "error": f"This run is already linked to the plan '{old}'. Nothing was changed. If the user wants it moved, "
                             "ask them, then call again with replace_existing=true."}])
        other = _links(conn).get(plan_id)
        if other and other != run_id and not allow_completed:
            raise Rejected([{"where": "plan_id", "error": f"This plan is already completed by run '{other}'. Ask the user; pass allow_completed=true only if two runs really belong to it."}])
        if not dry_run:
            store.apply_change(conn, {"kind": "run", "id": run_id, "deleted": False, "data": _stamped({**run, "planId": plan_id}, now)})
    return {"dry_run": dry_run, "written": not dry_run, "run": run_id, "plan": _plan_view(plan, {}),
            "next": "Dry run only: nothing was written." if dry_run else "Attached. Use get_run to see plan vs actual."}


def detach_run_from_plan(conn, run_id: str, dry_run: bool) -> dict:
    now = _now()
    with conn.transaction():
        _begin(conn, dry_run)
        run = _run(conn, run_id)
        if not run.get("planId"):
            return {"dry_run": dry_run, "written": False, "note": "This run is not linked to a plan."}
        if not dry_run:
            store.apply_change(conn, {"kind": "run", "id": run_id, "deleted": False,
                                      "data": _stamped({k: v for k, v in run.items() if k != "planId"}, now)})
    return {"dry_run": dry_run, "written": not dry_run, "run": run_id, "detached_from": run["planId"]}


def parse_day(value: str | None, name: str, end: bool = False) -> datetime | None:
    """A UTC date or timestamp for filtering runs (an end date covers the whole day)."""
    if not value:
        return None
    try:
        if len(value) == 10:
            d = datetime.combine(date.fromisoformat(value), datetime.min.time(), tzinfo=timezone.utc)
            return d + timedelta(days=1) if end else d
        t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(f"{name}: '{value}' is not a date like 2026-03-01 or a UTC time like 2026-03-01T08:00:00Z") from None
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)
