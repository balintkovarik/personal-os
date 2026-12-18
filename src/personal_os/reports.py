"""Read-only reports for checking imported data against the source app."""

import psycopg

from . import store
from .config import LOCAL_TZ

# Heaviest set, and best estimated 1RM (Epley, sets of 1-10 reps), per exercise.
# Warm-up sets and sets flagged for review are left out.
PRS_SQL = """
with clean as (
    select s.*, se.started_at, e.name as exercise, e.is_bodyweight, e.category
    from sets s
    join sessions se on se.id = s.session_id
    join exercises e on e.id = s.exercise_id
    where not s.needs_review and not s.prefilled and s.set_type <> 'warmup' and s.weight_kg is not null and s.reps > 0
),
heaviest as (
    select distinct on (exercise_id) exercise_id, exercise, category, is_bodyweight,
           weight_kg, reps, started_at
    from clean
    order by exercise_id, weight_kg desc, reps desc, started_at
),
e1rm as (
    select distinct on (exercise_id) exercise_id,
           round(weight_kg * (1 + reps / 30.0), 1) as e1rm, weight_kg, reps, started_at
    from clean
    where reps <= 10 and weight_kg > 0
    order by exercise_id, weight_kg * (1 + reps / 30.0) desc, started_at
),
volume as (
    select exercise_id, count(*) as sets from clean group by exercise_id
)
select h.exercise, h.category, h.is_bodyweight, v.sets,
       h.weight_kg, h.reps, h.started_at,
       x.e1rm, x.weight_kg, x.reps, x.started_at
from heaviest h
join volume v using (exercise_id)
left join e1rm x using (exercise_id)
order by v.sets desc
"""


def _d(ts) -> str:
    return ts.astimezone(LOCAL_TZ).strftime("%Y-%m-%d") if ts else ""


def _w(kg) -> str:
    return f"{kg.normalize():f}" if kg is not None else "-"


def prs_data(conn: psycopg.Connection) -> list[dict]:
    """Heaviest set and best estimated 1RM per exercise (see PRS_SQL), most-trained first. Weights in kg, dates UTC."""
    out = []
    for ex, cat, bw, sets, hw, hr, hd, e1, ew, er, ed in conn.execute(PRS_SQL).fetchall():
        out.append({
            "exercise": ex, "category": cat, "is_bodyweight": bw, "working_sets": sets,
            "heaviest_set": {"weight_kg": float(hw), "reps": hr, "date": store.iso(hd)},
            "best_e1rm": {"e1rm_kg": float(e1), "weight_kg": float(ew), "reps": er, "date": store.iso(ed)} if e1 else None,
        })
    return out


def prs(conn: psycopg.Connection) -> str:
    rows = conn.execute(PRS_SQL).fetchall()
    out = [f"{'Exercise':<30} {'Sets':>5}  {'Heaviest set':<26} {'Best e1RM (1-10 reps)':<30}"]
    for ex, cat, bw, sets, hw, hr, hd, e1, ew, er, ed in rows:
        prefix = "BW+" if bw else ""
        heaviest = f"{prefix}{_w(hw)} x {hr}  ({_d(hd)})"
        best = f"{e1}  ({_w(ew)} x {er}, {_d(ed)})" if e1 else "-"
        out.append(f"{ex:<30} {sets:>5}  {heaviest:<26} {best:<30}")
    return "\n".join(out)


def review(conn: psycopg.Connection) -> str:
    rows = conn.execute(
        """select se.started_at, se.name, e.name, s.position, s.weight_kg, s.reps, s.review_reason, s.notes
           from sets s join sessions se on se.id = s.session_id join exercises e on e.id = s.exercise_id
           where s.needs_review order by se.started_at, s.position"""
    ).fetchall()
    if not rows:
        return "Nothing to review."
    out = [f"{len(rows)} set(s) flagged for review (excluded from PRs):"]
    for ts, wname, ex, pos, w, r, reason, note in rows:
        out.append(
            f"  {ts.astimezone(LOCAL_TZ):%Y-%m-%d %H:%M}  {wname or '':<18} #{pos:<3} {ex:<24} "
            f"{_w(w)} kg x {r if r is not None else '-'}  [{reason}]" + (f"  note: {note}" if note else "")
        )
    return "\n".join(out)


def sessions(conn: psycopg.Connection, count: int = 3, date: str | None = None) -> str:
    """Random workouts (or all workouts on one local date), set by set, for spot-checking."""
    if date:
        ids = conn.execute(
            "select id from sessions where deleted_at is null and (started_at at time zone %s)::date = %s::date order by started_at",
            (str(LOCAL_TZ), date),
        ).fetchall()
    else:
        ids = conn.execute(
            "select id from sessions where deleted_at is null order by random() limit %s", (count,)
        ).fetchall()
    if not ids:
        return "No workouts found."
    out = []
    for (sid,) in ids:
        start, end, name = conn.execute(
            "select started_at, ended_at, name from sessions where id = %s", (sid,)
        ).fetchone()
        out.append(f"\n{start.astimezone(LOCAL_TZ):%Y-%m-%d %H:%M}-{end.astimezone(LOCAL_TZ):%H:%M}  {name or ''}")
        for ex, w, r, rpe, flag in conn.execute(
            """select e.name, s.weight_kg, s.reps, s.rpe, s.needs_review from sets s
               join exercises e on e.id = s.exercise_id where s.session_id = %s order by s.position""",
            (sid,),
        ):
            extra = (f"  RPE {rpe}" if rpe else "") + ("  [review]" if flag else "")
            out.append(f"  {ex:<28} {_w(w):>6} kg x {r if r is not None else '-'}{extra}")
    return "\n".join(out)
