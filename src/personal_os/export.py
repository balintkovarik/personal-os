"""Export training data as JSON in the web app's format (personal-os/training, version 2)."""

import json
from datetime import datetime, timezone

import psycopg

from . import store


def export_training(conn: psycopg.Connection) -> dict:
    by_kind: dict[str, list] = {k: [] for k in store.KINDS}
    for c in store.changes_since(conn, 0):
        if not c["deleted"]:
            by_kind[c["kind"]].append(c["data"])
    return {
        "format": "personal-os/training", "version": 2,
        "exportedAt": store.iso(datetime.now(timezone.utc)),
        "exercises": sorted(by_kind["exercise"], key=lambda e: e["name"]),
        "workouts": by_kind["workout"],
        "categories": by_kind["category"],
        "routines": sorted(by_kind["routine"], key=lambda r: r.get("position", 0)),
        "runPlans": by_kind["runPlan"],
        "runs": sorted(by_kind["run"], key=lambda r: r["startedAt"]),
        **({"settings": by_kind["settings"][0]} if by_kind["settings"] else {}),
    }


def write_export(conn: psycopg.Connection, path) -> dict:
    data = export_training(conn)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    return {"exercises": len(data["exercises"]), "workouts": len(data["workouts"])}
