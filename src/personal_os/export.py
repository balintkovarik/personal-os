"""Export training data as JSON in the web app's format (personal-os/training, version 1)."""

import json
from datetime import datetime, timezone

import psycopg


def _iso(ts: datetime | None) -> str | None:
    return ts.astimezone(timezone.utc).isoformat().replace("+00:00", "Z") if ts else None


def _num(v):
    return None if v is None else float(v)


def export_training(conn: psycopg.Connection) -> dict:
    exercises = [
        {"id": slug, "name": name, "category": category, "isBodyweight": bw, **({"variantOf": parent} if parent else {})}
        for slug, name, category, bw, parent in conn.execute(
            """select e.slug, e.name, e.category, e.is_bodyweight, p.slug
               from exercises e left join exercises p on p.id = e.variant_of order by e.name"""
        )
    ]
    sets_by_session: dict[int, list] = {}
    for row in conn.execute(
        """select s.session_id, s.id, e.slug, s.weight_kg, s.reps, s.rpe, s.notes, s.needs_review
           from sets s join exercises e on e.id = s.exercise_id order by s.session_id, s.position"""
    ):
        sets_by_session.setdefault(row[0], []).append(row[1:])

    workouts = []
    for sid, started, ended, name, notes, updated in conn.execute(
        "select id, started_at, ended_at, name, notes, updated_at from sessions order by started_at"
    ):
        blocks: list[dict] = []
        for set_id, slug, weight, reps, rpe, set_notes, review in sets_by_session.get(sid, []):
            # Consecutive sets of the same exercise form one block, as in the source app.
            if not blocks or blocks[-1]["exerciseId"] != slug:
                blocks.append({"id": f"db-{sid}-{len(blocks)}", "exerciseId": slug, "sets": []})
            item = {"id": f"db-set-{set_id}", "type": "normal", "weightKg": _num(weight), "reps": reps}
            if rpe is not None:
                item["rpe"] = float(rpe)
            if set_notes:
                item["notes"] = set_notes
            if review:
                item["needsReview"] = True
            blocks[-1]["sets"].append(item)
        workouts.append({
            "id": f"db-{sid}", "name": name or "Workout", "startedAt": _iso(started), "endedAt": _iso(ended),
            "bodyweightKg": None, **({"notes": notes} if notes else {}), "blocks": blocks, "updatedAt": _iso(updated),
        })

    return {
        "format": "personal-os/training", "version": 1,
        "exportedAt": _iso(datetime.now(timezone.utc)),
        "exercises": exercises, "workouts": workouts,
    }


def write_export(conn: psycopg.Connection, path) -> dict:
    data = export_training(conn)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    return {"exercises": len(data["exercises"]), "workouts": len(data["workouts"])}
