"""Read-only training queries behind the MCP tools. Every query is parameterised; nothing here takes SQL from a caller.

Conventions: weights in kg, durations in seconds or minutes as named, timestamps in UTC (ISO 8601 with Z).
A "working set" is a set that is not a warm-up and not flagged for review; PRs, volume and e1RM only count those
(the same rule as reports.PRS_SQL). Estimated 1RM is Epley (weight x (1 + reps / 30)) on working sets of 1-10 reps.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any

import psycopg

from . import reports, store
from .catalog import normalize_alias

WORKING = "s.set_type <> 'warmup' and not s.needs_review and not s.prefilled"
E1RM = "(s.weight_kg * (1 + s.reps / 30.0))"
E1RM_OK = "s.reps between 1 and 10 and s.weight_kg > 0"
PERIODS = {"week": "week", "month": "month"}


class NotFound(LookupError):
    """The caller named something that does not exist; the message says what to try instead."""


def iso(ts: datetime | None) -> str | None:
    return store.iso(ts)


def _f(v) -> float | None:
    return None if v is None else float(v)


def _r1(v) -> float | None:
    return None if v is None else round(float(v), 1)


def parse_when(value: str | None, name: str, end: bool = False) -> datetime | None:
    """An ISO date (2026-03-01) or timestamp. No time zone means UTC. A date given as an end bound covers that whole day."""
    if value is None or value == "":
        return None
    try:
        if len(value) == 10:
            d = datetime.combine(date.fromisoformat(value), datetime.min.time(), tzinfo=timezone.utc)
            return d + timedelta(days=1) if end else d
        ts = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(f"{name} must be an ISO date (2026-03-01) or timestamp (2026-03-01T08:00:00Z)") from None
    return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)


def _range(since, until, column: str = "se.started_at") -> tuple[str, list[Any]]:
    sql, params = "", []
    if since:
        sql += f" and {column} >= %s"
        params.append(since)
    if until:
        sql += f" and {column} < %s"
        params.append(until)
    return sql, params


def _like(text: str) -> str:
    return "%" + text.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"


# --- Exercises -------------------------------------------------------------------------


def resolve_exercise(conn: psycopg.Connection, ref: str) -> tuple[int, str, str]:
    """(id, slug, name) for an exercise given as slug, exact name, known alias or an unambiguous part of the name."""
    ref = ref.strip()
    tries = (
        ("select id, slug, name from exercises where slug = %s and deleted_at is null", ref.lower()),
        ("select id, slug, name from exercises where lower(name) = lower(%s) and deleted_at is null", ref),
        ("select e.id, e.slug, e.name from exercise_aliases a join exercises e on e.id = a.exercise_id where a.alias = %s and e.deleted_at is null", normalize_alias(ref)),
    )
    for sql, param in tries:
        row = conn.execute(sql, (param,)).fetchone()
        if row:
            return row
    rows = conn.execute(
        "select id, slug, name from exercises where deleted_at is null and name ilike %s escape '!' order by name limit 6", (_like(ref),)
    ).fetchall()
    if len(rows) == 1:
        return rows[0]
    hint = f" Did you mean: {', '.join(r[2] + ' (' + r[1] + ')' for r in rows)}?" if rows else " Use list_exercises to see what exists."
    raise NotFound(f"No exercise matches '{ref}'." + hint)


def list_exercises(conn, query: str | None, category: str | None, limit: int, offset: int) -> dict:
    where, params = "e.deleted_at is null", []
    if query:
        where += " and e.name ilike %s escape '!'"
        params.append(_like(query))
    if category:
        where += " and e.category = %s"
        params.append(category.strip().lower())
    total = conn.execute(f"select count(*) from exercises e where {where}", params).fetchone()[0]
    rows = conn.execute(
        f"""select e.slug, e.name, e.category, e.exercise_type, e.is_bodyweight, p.slug,
                   count(s.id) filter (where {WORKING}), max(se.started_at)
            from exercises e left join exercises p on p.id = e.variant_of
            left join sets s on s.exercise_id = e.id left join sessions se on se.id = s.session_id
            where {where}
            group by e.id, p.slug order by 7 desc, e.name limit %s offset %s""",
        [*params, limit, offset],
    ).fetchall()
    items = [
        {"id": slug, "name": name, "category": cat, "type": typ, "is_bodyweight": bw, "variant_of": parent,
         "working_sets_logged": sets, "last_performed": iso(last)}
        for slug, name, cat, typ, bw, parent, sets, last in rows
    ]
    return _page("exercises", items, total, limit, offset)


def _page(key: str, items: list, total: int, limit: int, offset: int) -> dict:
    return {key: items, "total": total, "limit": limit, "offset": offset, "has_more": offset + len(items) < total}


# --- Workouts --------------------------------------------------------------------------


def list_workouts(conn, limit: int, offset: int, since: datetime | None, until: datetime | None, exercise: str | None) -> dict:
    where, params = "se.deleted_at is null", []
    extra, p = _range(since, until)
    where, params = where + extra, params + p
    if exercise:
        ex_id = resolve_exercise(conn, exercise)[0]
        where += " and exists (select 1 from blocks b where b.session_id = se.id and b.exercise_id = %s)"
        params.append(ex_id)
    total = conn.execute(f"select count(*) from sessions se where {where}", params).fetchone()[0]
    rows = conn.execute(
        f"""select se.uid, se.name, se.started_at, se.ended_at, se.bodyweight_kg,
                   (select coalesce(array_agg(x.name order by x.pos), '{{}}') from
                      (select e.name, min(b.position) as pos from blocks b join exercises e on e.id = b.exercise_id
                       where b.session_id = se.id group by e.name) x),
                   count(s.id) filter (where {WORKING}),
                   coalesce(sum(s.reps) filter (where {WORKING}), 0),
                   coalesce(sum(s.weight_kg * s.reps) filter (where {WORKING} and s.weight_kg > 0), 0)
            from sessions se left join sets s on s.session_id = se.id
            where {where} group by se.id order by se.started_at desc limit %s offset %s""",
        [*params, limit, offset],
    ).fetchall()
    items = [
        {"id": uid, "name": name or "Workout", "started_at": iso(start), "ended_at": iso(end),
         "duration_minutes": round((end - start).total_seconds() / 60) if end else None,
         "bodyweight_kg": _f(bw), "exercises": names, "working_sets": sets, "total_reps": int(reps), "volume_kg": _r1(vol)}
        for uid, name, start, end, bw, names, sets, reps, vol in rows
    ]
    return _page("workouts", items, total, limit, offset)


def get_workout(conn, workout_id: str) -> dict:
    found = store.read_workouts(conn, [workout_id])
    if not found:
        raise NotFound(f"No workout with id '{workout_id}'. Ids come from list_workouts.")
    w = found[0]
    names = dict(conn.execute("select slug, name from exercises").fetchall())
    started, ended = store.parse_ts(w["startedAt"], "startedAt"), (store.parse_ts(w["endedAt"], "endedAt") if w.get("endedAt") else None)
    blocks = []
    for b in w["blocks"]:
        sets = [
            {"type": s["type"], "weight_kg": s["weightKg"], "reps": s["reps"],
             **{k: s[k] for k in ("rpe", "durationS", "distanceM", "notes", "needsReview") if k in s}}
            for s in b["sets"]
        ]
        blocks.append({"exercise": names.get(b["exerciseId"], b["exerciseId"]), "exercise_id": b["exerciseId"],
                       **({"note": b["note"]} if b.get("note") else {}), **({"superset_id": b["supersetId"]} if b.get("supersetId") else {}),
                       "sets": sets})
    return {
        "id": w["id"], "name": w["name"], "started_at": w["startedAt"], "ended_at": w.get("endedAt"),
        "duration_minutes": round((ended - started).total_seconds() / 60) if ended else None,
        "bodyweight_kg": w.get("bodyweightKg"), **({"notes": w["notes"]} if w.get("notes") else {}),
        **({"routine_id": w["routineId"]} if w.get("routineId") else {}),
        "exercises": blocks,
        "note": "Weights in kg (for bodyweight exercises: the added load only). Set types: normal, warmup, drop, failure. needsReview marks suspicious sets that are left out of records and totals.",
    }


# --- Progress --------------------------------------------------------------------------


def exercise_history(conn, exercise: str, since, until, limit: int) -> dict:
    ex_id, slug, name = resolve_exercise(conn, exercise)
    extra, params = _range(since, until)
    sessions = conn.execute(
        f"""select se.id, se.uid, se.started_at from sessions se
            where se.deleted_at is null and exists (select 1 from sets s where s.session_id = se.id and s.exercise_id = %s){extra}
            order by se.started_at desc limit %s""",
        [ex_id, *params, limit],
    ).fetchall()
    by_id = {sid: {"workout_id": uid, "date": iso(ts), "sets": []} for sid, uid, ts in sessions}
    for sid, typ, w, reps, rpe, dur, dist, review in conn.execute(
        """select s.session_id, s.set_type, s.weight_kg, s.reps, s.rpe, s.duration_s, s.distance_m, s.needs_review
           from sets s where s.exercise_id = %s and s.session_id = any(%s) and not s.prefilled
           order by s.session_id, s.position""",
        (ex_id, list(by_id)),
    ):
        item = {"type": typ, "weight_kg": _f(w), "reps": reps}
        for k, v in (("rpe", _f(rpe)), ("duration_s", dur), ("distance_m", _f(dist))):
            if v is not None:
                item[k] = v
        if review:
            item["needs_review"] = True
        by_id[sid]["sets"].append(item)
    out = []
    for entry in by_id.values():
        work = [s for s in entry["sets"] if s["type"] != "warmup" and not s.get("needs_review")]
        e1 = [s["weight_kg"] * (1 + s["reps"] / 30) for s in work if s["reps"] and 1 <= s["reps"] <= 10 and s["weight_kg"]]
        entry["working_sets"] = len(work)
        entry["volume_kg"] = round(sum(s["weight_kg"] * s["reps"] for s in work if s["weight_kg"] and s["reps"]), 1)
        entry["best_e1rm_kg"] = round(max(e1), 1) if e1 else None
        out.append(entry)
    return {"exercise": name, "exercise_id": slug, "sessions": out, "newest_first": True,
            "note": "e1RM = Epley estimate from working sets of 1-10 reps. Warm-up and review-flagged sets are not counted in the totals."}


def exercise_progress(conn, exercise: str, bucket: str, since, until, limit: int) -> dict:
    ex_id, slug, name = resolve_exercise(conn, exercise)
    if bucket == "session":
        period, group = "se.started_at", "se.id, se.started_at"
    else:
        period, group = f"date_trunc('{PERIODS[bucket]}', se.started_at at time zone 'UTC')", "1"
    extra, params = _range(since, until)
    rows = conn.execute(
        f"""select {period}, count(distinct se.id), count(*), coalesce(sum(s.reps), 0), max(s.weight_kg),
                   max(case when {E1RM_OK} then {E1RM} end),
                   coalesce(sum(s.weight_kg * s.reps) filter (where s.weight_kg > 0), 0)
            from sets s join sessions se on se.id = s.session_id
            where s.exercise_id = %s and se.deleted_at is null and {WORKING}{extra}
            group by {group} order by 1 desc limit %s""",
        [ex_id, *params, limit],
    ).fetchall()
    points = [
        {("date" if bucket == "session" else "period_start"): iso(p.replace(tzinfo=timezone.utc) if p.tzinfo is None else p),
         "sessions": n, "working_sets": sets, "total_reps": int(reps), "max_weight_kg": _f(mw), "best_e1rm_kg": _r1(e1), "volume_kg": _r1(vol)}
        for p, n, sets, reps, mw, e1, vol in rows
    ]
    return {"exercise": name, "exercise_id": slug, "bucket": bucket, "points": points, "newest_first": True,
            "note": "Periods are UTC calendar weeks (Monday start) or months; periods without training are missing. e1RM = Epley on working sets of 1-10 reps."}


def personal_records(conn, exercise: str | None, limit: int) -> dict:
    rows = reports.prs_data(conn)
    if exercise:
        wanted = exercise.strip().lower()
        rows = [r for r in rows if wanted in r["exercise"].lower()]
    return {"records": rows[:limit], "total": len(rows),
            "note": "Per exercise: the heaviest working set and the best estimated 1RM (Epley, 1-10 reps). Warm-ups and review-flagged sets are excluded. Sorted by working sets logged."}


# --- Summaries -------------------------------------------------------------------------


def training_summary(conn, period: str, count: int, since, until) -> dict:
    extra, params = _range(since, until)
    trunc = f"date_trunc('{PERIODS[period]}', se.started_at at time zone 'UTC')"
    rows = conn.execute(
        f"""select {trunc}, count(distinct se.id), count(distinct (se.started_at at time zone 'UTC')::date),
                   coalesce(sum(extract(epoch from se.ended_at - se.started_at)) / 60, 0),
                   count(s.id), coalesce(sum(s.reps), 0), coalesce(sum(s.weight_kg * s.reps) filter (where s.weight_kg > 0), 0),
                   count(distinct s.exercise_id)
            from sessions se left join sets s on s.session_id = se.id and {WORKING}
            where se.deleted_at is null{extra} group by 1 order by 1 desc limit %s""",
        [*params, count],
    ).fetchall()
    starts = [r[0] for r in rows]
    cats: dict[datetime, dict[str, int]] = {}
    if starts:
        for p, cat, n in conn.execute(
            f"""select {trunc}, e.category, count(*) from sets s join sessions se on se.id = s.session_id
                join exercises e on e.id = s.exercise_id
                where se.deleted_at is null and {WORKING} and {trunc} = any(%s) group by 1, 2""",
            (starts,),
        ):
            cats.setdefault(p, {})[cat] = n
    periods = [
        {"period_start": iso(p.replace(tzinfo=timezone.utc)), "workouts": w, "training_days": days, "duration_minutes": round(float(mins)),
         "working_sets": sets, "total_reps": int(reps), "volume_kg": _r1(vol), "distinct_exercises": ex,
         "working_sets_by_category": dict(sorted(cats.get(p, {}).items(), key=lambda kv: -kv[1]))}
        for p, w, days, mins, sets, reps, vol, ex in rows
    ]
    return {"period": period, "periods": periods, "newest_first": True,
            "note": "Periods are UTC calendar weeks (Monday start) or months; periods without training are missing, not zero. Volume = sum of weight x reps over working sets with an external load."}


def routines(conn) -> dict:
    names = dict(conn.execute("select slug, name from exercises").fetchall())
    out = []
    for r in store.read_routines(conn):
        items = [{**e, "exerciseName": names.get(e.get("exerciseId"), e.get("exerciseId"))} if isinstance(e, dict) else e for e in r.get("exercises", [])]
        out.append({**r, "exercises": items})
    return {"routines": out, "note": "Planned routines from the app. Weights, if any, are in kg."}
