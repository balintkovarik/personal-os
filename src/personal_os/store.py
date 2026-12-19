"""Records as the web app sees them, read from and written to Postgres.

Kinds: category, exercise, workout, routine, settings, runPlan, run. Each record has a text id and an
updatedAt; writes keep whichever version is newer (last writer wins). Deletions are kept
as tombstones (deleted_at) so every device learns about them.
"""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

KINDS = ("settings", "category", "exercise", "routine", "runPlan", "workout", "run")
SET_TYPES = {"normal", "warmup", "drop", "failure"}
EXERCISE_TYPES = {"weight_reps", "bodyweight_reps", "assisted_bodyweight", "reps_only", "duration", "distance_duration"}


class Invalid(ValueError):
    """A record the server will not store; reported back to the client."""

    code: str | None = None


class Duplicate(Invalid):
    """A run from a file that is already stored under another id."""

    code = "duplicate"


def iso(ts: datetime | None) -> str | None:
    return ts.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z") if ts else None


def parse_ts(value: Any, field: str) -> datetime:
    if not isinstance(value, str):
        raise Invalid(f"{field} must be an ISO timestamp")
    try:
        ts = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as e:
        raise Invalid(f"{field}: {e}") from None
    if ts.tzinfo is None:
        raise Invalid(f"{field} must include a time zone")
    return ts


def _num(v: Decimal | None) -> float | None:
    return None if v is None else float(v)


def _opt_num(d: dict, key: str, lo: float, hi: float, integer: bool = False):
    v = d.get(key)
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise Invalid(f"{key} must be a number")
    if not lo <= v <= hi:
        raise Invalid(f"{key} {v} is out of range")
    return int(round(v)) if integer else v


def _text(d: dict, key: str, required: bool = False, limit: int = 10000) -> str | None:
    v = d.get(key)
    if v is None or v == "":
        if required:
            raise Invalid(f"{key} is required")
        return None
    if not isinstance(v, str) or len(v) > limit:
        raise Invalid(f"{key} must be text up to {limit} characters")
    return v


def _compact(d: dict) -> dict:
    return {k: v for k, v in d.items() if v is not None and v is not False}


# --- Reading ---------------------------------------------------------------------


def cursor(conn: psycopg.Connection) -> int:
    return conn.execute(
        """select greatest(
             (select coalesce(max(change_seq), 0) from categories),
             (select coalesce(max(change_seq), 0) from exercises),
             (select coalesce(max(change_seq), 0) from sessions),
             (select coalesce(max(change_seq), 0) from routines),
             (select coalesce(max(change_seq), 0) from run_plans),
             (select coalesce(max(change_seq), 0) from runs),
             (select coalesce(max(change_seq), 0) from app_settings))"""
    ).fetchone()[0]


def changes_since(conn: psycopg.Connection, since: int, only: set[tuple[str, str]] | None = None) -> list[dict]:
    """Every record changed after `since`, plus the records named in `only` (whatever their change_seq)."""
    only = only or set()
    pick = lambda kind: [i for k, i in only if k == kind]  # noqa: E731
    out: list[dict] = []

    for id_, doc, updated, deleted in conn.execute(
        "select id, doc, updated_at, deleted_at from app_settings where change_seq > %s or id = any(%s)", (since, pick("settings"))
    ):
        out.append(_tomb("settings", id_) if deleted else {"kind": "settings", "id": id_, "deleted": False, "data": {**doc, "updatedAt": iso(updated)}})

    for id_, name, pos, updated, deleted in conn.execute(
        "select id, name, position, updated_at, deleted_at from categories where change_seq > %s or id = any(%s) order by position",
        (since, pick("category")),
    ):
        out.append(_tomb("category", id_) if deleted else
                   {"kind": "category", "id": id_, "deleted": False, "data": {"id": id_, "name": name, "position": pos, "updatedAt": iso(updated)}})

    for row in conn.execute(
        """select e.slug, e.name, e.category, e.exercise_type, e.is_bodyweight, e.unilateral, e.bodyweight_factor,
                  p.slug, e.notes, e.updated_at, e.deleted_at
           from exercises e left join exercises p on p.id = e.variant_of
           where e.change_seq > %s or e.slug = any(%s)""",
        (since, pick("exercise")),
    ):
        slug, name, cat, typ, bw, uni, factor, parent, notes, updated, deleted = row
        out.append(_tomb("exercise", slug) if deleted else {"kind": "exercise", "id": slug, "deleted": False, "data": {
            "id": slug, "name": name, "category": cat, "type": typ, "isBodyweight": bw,
            **_compact({"unilateral": uni, "bodyweightFactor": _num(factor), "variantOf": parent, "notes": notes}),
            "updatedAt": iso(updated),
        }})

    for uid, doc, updated, deleted in conn.execute(
        "select uid, doc, updated_at, deleted_at from routines where change_seq > %s or uid = any(%s)", (since, pick("routine"))
    ):
        out.append(_tomb("routine", uid) if deleted else {"kind": "routine", "id": uid, "deleted": False, "data": {**doc, "id": uid, "updatedAt": iso(updated)}})

    for uid, doc, day, updated, deleted in conn.execute(
        "select uid, doc, planned_date, updated_at, deleted_at from run_plans where change_seq > %s or uid = any(%s)", (since, pick("runPlan"))
    ):
        out.append(_tomb("runPlan", uid) if deleted else {"kind": "runPlan", "id": uid, "deleted": False, "data": _plan_data(uid, doc, updated)})

    for row in conn.execute(_RUN_SELECT + " where change_seq > %s or uid = any(%s)", (since, pick("run"))):
        out.append(_tomb("run", row[0]) if row[-1] else {"kind": "run", "id": row[0], "deleted": False, "data": _run_data(row)})

    sessions = conn.execute(
        """select id, uid, name, started_at, ended_at, bodyweight_kg, notes, routine_uid, updated_at, deleted_at
           from sessions where change_seq > %s or uid = any(%s) order by started_at""",
        (since, pick("workout")),
    ).fetchall()
    live = [r[0] for r in sessions if r[9] is None]
    out.extend(_workouts(conn, sessions, live))
    return out


def read_workouts(conn: psycopg.Connection, uids: list[str]) -> list[dict]:
    """Complete workouts (blocks and sets, as the web app sees them) by id. Unknown or deleted ids are left out."""
    rows = conn.execute(
        """select id, uid, name, started_at, ended_at, bodyweight_kg, notes, routine_uid, updated_at, deleted_at
           from sessions where uid = any(%s) and deleted_at is null order by started_at""",
        (uids,),
    ).fetchall()
    return [c["data"] for c in _workouts(conn, rows, [r[0] for r in rows])]


def read_routines(conn: psycopg.Connection) -> list[dict]:
    return [
        {**doc, "id": uid, "updatedAt": iso(updated)}
        for uid, doc, updated in conn.execute("select uid, doc, updated_at from routines where deleted_at is null order by position, name")
    ]


def _plan_data(uid: str, doc: dict, updated: datetime) -> dict:
    return {**doc, "id": uid, "updatedAt": iso(updated)}


_RUN_SELECT = """select uid, name, started_at, distance_m, duration_s, elapsed_s, avg_hr, max_hr, elevation_gain_m, laps, plan_uid,
                        source, external_id, notes, updated_at, deleted_at from runs"""


def _run_data(row: tuple) -> dict:
    uid, name, started, dist, moving, elapsed, avg, mx, gain, laps, plan, source, ext, notes, updated, _ = row
    return {"id": uid, "startedAt": iso(started), "distanceM": _num(dist), "source": source, "updatedAt": iso(updated),
            **_compact({"name": name, "movingS": moving, "elapsedS": elapsed, "avgHr": avg, "maxHr": mx, "elevationGainM": _num(gain),
                        "laps": laps, "planId": plan, "externalId": ext, "notes": notes})}


def read_run_plans(conn: psycopg.Connection) -> list[dict]:
    """Live run plans in app shape, by planned date (undated templates last), then name."""
    return [_plan_data(u, d, up) for u, d, up in conn.execute(
        "select uid, doc, updated_at from run_plans where deleted_at is null order by planned_date nulls last, name")]


def read_runs(conn: psycopg.Connection) -> list[dict]:
    """Live runs in app shape, newest first."""
    return [_run_data(r) for r in conn.execute(_RUN_SELECT + " where deleted_at is null order by started_at desc")]


def _tomb(kind: str, id_: str) -> dict:
    return {"kind": kind, "id": id_, "deleted": True}


def _workouts(conn: psycopg.Connection, sessions: list[tuple], live: list[int]) -> list[dict]:
    blocks: dict[int, list[dict]] = {}
    by_block: dict[int, dict] = {}
    for bid, sid, uid, slug, note, sup in conn.execute(
        """select b.id, b.session_id, b.uid, e.slug, b.note, b.superset_uid
           from blocks b join exercises e on e.id = b.exercise_id
           where b.session_id = any(%s) order by b.session_id, b.position""",
        (live,),
    ):
        block = {"id": uid, "exerciseId": slug, **_compact({"note": note, "supersetId": sup}), "sets": []}
        blocks.setdefault(sid, []).append(block)
        by_block[bid] = block
    for bid, uid, typ, w, reps, dur, dist, rpe, notes, review, prefilled in conn.execute(
        """select block_id, uid, set_type, weight_kg, reps, duration_s, distance_m, rpe, notes, needs_review, prefilled
           from sets where session_id = any(%s) order by session_id, position""",
        (live,),
    ):
        item = {"id": uid, "type": typ, "weightKg": _num(w), "reps": reps,
                **_compact({"durationS": dur, "distanceM": _num(dist), "rpe": _num(rpe), "notes": notes, "needsReview": review, "prefilled": prefilled})}
        by_block[bid]["sets"].append(item)

    out = []
    for sid, uid, name, started, ended, bw, notes, routine, updated, deleted in sessions:
        if deleted:
            out.append(_tomb("workout", uid))
            continue
        out.append({"kind": "workout", "id": uid, "deleted": False, "data": {
            "id": uid, "name": name or "Workout", "startedAt": iso(started), "endedAt": iso(ended),
            "bodyweightKg": _num(bw), **_compact({"notes": notes, "routineId": routine}),
            "blocks": blocks.get(sid, []), "updatedAt": iso(updated),
        }})
    return out


# --- Writing ---------------------------------------------------------------------

_TABLES = {
    "settings": ("app_settings", "id"),
    "category": ("categories", "id"),
    "exercise": ("exercises", "slug"),
    "routine": ("routines", "uid"),
    "runPlan": ("run_plans", "uid"),
    "workout": ("sessions", "uid"),
    "run": ("runs", "uid"),
}


def _current(conn: psycopg.Connection, kind: str, id_: str):
    table, key = _TABLES[kind]
    return conn.execute(f"select {key}, updated_at, deleted_at from {table} where {key} = %s", (id_,)).fetchone()


def apply_change(conn: psycopg.Connection, change: dict) -> str:
    """Store one change. Returns "applied", or "stale" when the server already has a newer version."""
    kind, id_ = change.get("kind"), change.get("id")
    if kind not in _TABLES or not isinstance(id_, str) or not 0 < len(id_) <= 200:
        raise Invalid("unknown kind or bad id")
    current = _current(conn, kind, id_)

    if change.get("deleted"):
        if current and current[2] is None:
            _delete(conn, kind, id_)
        return "applied"

    data = change.get("data")
    if not isinstance(data, dict):
        raise Invalid("data is missing")
    # A device clock running ahead must not make its version unbeatable.
    updated = min(parse_ts(data.get("updatedAt"), "updatedAt"), datetime.now(timezone.utc))
    if current and current[1] > updated:
        return "stale"
    {"settings": _put_settings, "category": _put_category, "exercise": _put_exercise,
     "routine": _put_routine, "runPlan": _put_run_plan, "workout": _put_workout, "run": _put_run}[kind](conn, id_, data, updated)
    return "applied"


def _delete(conn: psycopg.Connection, kind: str, id_: str) -> None:
    table, key = _TABLES[kind]
    conn.execute(f"update {table} set deleted_at = now(), updated_at = now() where {key} = %s", (id_,))
    if kind == "workout":
        # The sets go; the tombstone stays so other devices and the importer know.
        conn.execute("delete from blocks where session_id = (select id from sessions where uid = %s)", (id_,))


def _put_settings(conn, id_, data, updated):
    doc = {k: v for k, v in data.items() if k != "updatedAt"}
    conn.execute(
        """insert into app_settings (id, doc, updated_at) values (%s, %s, %s)
           on conflict (id) do update set doc = excluded.doc, updated_at = excluded.updated_at, deleted_at = null""",
        (id_, Jsonb(doc), updated),
    )


def _put_category(conn, id_, data, updated):
    name = _text(data, "name", required=True, limit=100)
    pos = _opt_num(data, "position", -1e6, 1e6, integer=True) or 0
    conn.execute(
        """insert into categories (id, name, position, updated_at) values (%s, %s, %s, %s)
           on conflict (id) do update set name = excluded.name, position = excluded.position,
               updated_at = excluded.updated_at, deleted_at = null""",
        (id_, name, pos, updated),
    )


def _ensure_category(conn, cat: str):
    conn.execute(
        "insert into categories (id, name, position) values (%s, %s, 100) on conflict (id) do nothing",
        (cat, cat.replace("-", " ").title()),
    )


def _put_exercise(conn, id_, data, updated):
    name = _text(data, "name", required=True, limit=200)
    cat = _text(data, "category", required=True, limit=200)
    typ = data.get("type") or ("bodyweight_reps" if data.get("isBodyweight") else "weight_reps")
    if typ not in EXERCISE_TYPES:
        raise Invalid(f"unknown exercise type {typ}")
    factor = _opt_num(data, "bodyweightFactor", 0, 1)
    variant = _text(data, "variantOf", limit=200)
    parent = conn.execute("select id from exercises where slug = %s", (variant,)).fetchone() if variant else None
    _ensure_category(conn, cat)
    conn.execute(
        """insert into exercises (slug, name, category, is_bodyweight, exercise_type, unilateral, bodyweight_factor,
                                  variant_of, notes, updated_at)
           values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
           on conflict (slug) do update set name = excluded.name, category = excluded.category,
               is_bodyweight = excluded.is_bodyweight, exercise_type = excluded.exercise_type,
               unilateral = excluded.unilateral, bodyweight_factor = excluded.bodyweight_factor,
               variant_of = excluded.variant_of, notes = excluded.notes,
               updated_at = excluded.updated_at, deleted_at = null""",
        (id_, name, cat, typ in ("bodyweight_reps", "assisted_bodyweight", "reps_only"), typ, bool(data.get("unilateral")),
         factor, parent[0] if parent else None, _text(data, "notes"), updated),
    )


def _put_routine(conn, id_, data, updated):
    name = _text(data, "name", required=True, limit=200)
    if not isinstance(data.get("exercises"), list):
        raise Invalid("routine exercises must be a list")
    doc = {k: v for k, v in data.items() if k not in ("id", "updatedAt")}
    conn.execute(
        """insert into routines (uid, name, position, doc, updated_at) values (%s, %s, %s, %s, %s)
           on conflict (uid) do update set name = excluded.name, position = excluded.position, doc = excluded.doc,
               updated_at = excluded.updated_at, deleted_at = null""",
        (id_, name, _opt_num(data, "position", -1e6, 1e6, integer=True) or 0, Jsonb(doc), updated),
    )


def _put_run_plan(conn, id_, data, updated):
    from . import running

    doc = running.validate_plan(data)
    conn.execute(
        """insert into run_plans (uid, name, kind, planned_date, doc, updated_at) values (%s, %s, %s, %s, %s, %s)
           on conflict (uid) do update set name = excluded.name, kind = excluded.kind, planned_date = excluded.planned_date,
               doc = excluded.doc, updated_at = excluded.updated_at, deleted_at = null""",
        (id_, doc["name"], doc["kind"], doc.get("date"), Jsonb(doc), updated),
    )


def _put_run(conn, id_, data, updated):
    from . import running

    doc = running.validate_run(data)
    ext = doc.get("externalId")
    if ext:
        other = conn.execute("select uid from runs where external_id = %s and uid <> %s and deleted_at is null", (ext, id_)).fetchone()
        if other:
            raise Duplicate(f"a run from this file already exists ({other[0]})")
    conn.execute(
        """insert into runs (uid, name, started_at, distance_m, duration_s, elapsed_s, avg_hr, max_hr, elevation_gain_m, laps,
                             plan_uid, source, external_id, notes, updated_at)
           values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
           on conflict (uid) do update set name = excluded.name, started_at = excluded.started_at, distance_m = excluded.distance_m,
               duration_s = excluded.duration_s, elapsed_s = excluded.elapsed_s, avg_hr = excluded.avg_hr, max_hr = excluded.max_hr,
               elevation_gain_m = excluded.elevation_gain_m, laps = excluded.laps, plan_uid = excluded.plan_uid,
               source = excluded.source, external_id = excluded.external_id, notes = excluded.notes,
               updated_at = excluded.updated_at, deleted_at = null""",
        (id_, doc.get("name"), parse_ts(doc["startedAt"], "startedAt"), doc["distanceM"], doc.get("movingS"), doc.get("elapsedS"), doc.get("avgHr"),
         doc.get("maxHr"), doc.get("elevationGainM"), Jsonb(doc["laps"]) if doc.get("laps") else None, doc.get("planId"),
         doc["source"], ext, doc.get("notes"), updated),
    )


def _exercise_pk(conn, slug: str) -> int:
    row = conn.execute("select id from exercises where slug = %s", (slug,)).fetchone()
    if row:
        return row[0]
    # The exercise has not reached the server (should not happen: exercises sync first). Keep the sets anyway.
    _ensure_category(conn, "other")
    return conn.execute(
        "insert into exercises (slug, name, category) values (%s, 'Unknown exercise', 'other') returning id", (slug,)
    ).fetchone()[0]


def _put_workout(conn, id_, data, updated):
    started = parse_ts(data.get("startedAt"), "startedAt")
    ended = parse_ts(data["endedAt"], "endedAt") if data.get("endedAt") else None
    if ended and ended < started:
        raise Invalid("endedAt is before startedAt")
    blocks = data.get("blocks")
    if not isinstance(blocks, list):
        raise Invalid("blocks must be a list")
    fields = (_text(data, "name", limit=200), started, ended, _opt_num(data, "bodyweightKg", 0.01, 999),
              _text(data, "notes"), _text(data, "routineId", limit=200), updated)
    row = conn.execute("select id, source from sessions where uid = %s", (id_,)).fetchone()
    if row:
        sid = row[0]
        conn.execute(
            """update sessions set name = %s, started_at = %s, ended_at = %s, bodyweight_kg = %s, notes = %s,
                   routine_uid = %s, updated_at = %s, deleted_at = null, edited_in_app = edited_in_app or source <> 'app'
               where id = %s""",
            (*fields, sid),
        )
        conn.execute("delete from blocks where session_id = %s", (sid,))
    else:
        sid = conn.execute(
            """insert into sessions (name, started_at, ended_at, bodyweight_kg, notes, routine_uid, updated_at, uid, source)
               values (%s, %s, %s, %s, %s, %s, %s, %s, 'app') returning id""",
            (*fields, id_),
        ).fetchone()[0]

    position = 0
    for bpos, b in enumerate(blocks):
        if not isinstance(b, dict) or not isinstance(b.get("exerciseId"), str) or not isinstance(b.get("sets"), list):
            raise Invalid("bad block")
        ex = _exercise_pk(conn, b["exerciseId"])
        bid = conn.execute(
            "insert into blocks (session_id, uid, position, exercise_id, note, superset_uid) values (%s, %s, %s, %s, %s, %s) returning id",
            (sid, _text(b, "id", required=True, limit=200), bpos, ex, _text(b, "note"), _text(b, "supersetId", limit=200)),
        ).fetchone()[0]
        for s in b["sets"]:
            if not isinstance(s, dict):
                raise Invalid("bad set")
            typ = s.get("type", "normal")
            if typ not in SET_TYPES:
                raise Invalid(f"unknown set type {typ}")
            position += 1
            conn.execute(
                """insert into sets (session_id, block_id, exercise_id, position, uid, set_type, weight_kg, reps,
                                     duration_s, distance_m, rpe, notes, needs_review, prefilled, source)
                   values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'app')""",
                (sid, bid, ex, position, _text(s, "id", required=True, limit=200), typ,
                 _opt_num(s, "weightKg", 0, 9999.99), _opt_num(s, "reps", 0, 100000, integer=True),
                 _opt_num(s, "durationS", 0, 10**7, integer=True), _opt_num(s, "distanceM", 0, 10**8),
                 _opt_num(s, "rpe", 1, 10), _text(s, "notes"), bool(s.get("needsReview")), bool(s.get("prefilled"))),
            )


def apply_changes(conn: psycopg.Connection, changes: list) -> tuple[list[dict], set[tuple[str, str]]]:
    """Apply a batch; each change in its own savepoint so one bad record does not block the rest.

    Returns the problems and the records whose server version the client must receive
    (stale or rejected writes).
    """
    problems, resend = [], set()
    order = {k: i for i, k in enumerate(KINDS)}
    for change in sorted((c for c in changes if isinstance(c, dict)), key=lambda c: order.get(c.get("kind"), 99)):
        key = (change.get("kind"), change.get("id"))
        try:
            with conn.transaction():
                if apply_change(conn, change) == "stale":
                    resend.add(key)
        except (Invalid, psycopg.errors.DataError, psycopg.errors.IntegrityError) as e:
            problems.append({"kind": key[0], "id": key[1], "error": str(e).splitlines()[0][:300],
                             **({"code": e.code} if getattr(e, "code", None) else {})})
            if isinstance(key[0], str) and isinstance(key[1], str):
                resend.add(key)
    return problems, resend
