"""Validated writes behind the MCP write tools: workouts, routines and custom exercises.

Records are built exactly as the web app builds them (the shapes in web/src/data/types.ts) and stored through
store.apply_change, the same code the /api/sync handler uses. They get source 'app', a fresh updatedAt and a new
change_seq, so the web app receives them at its next sync like anything made on another device.

Rules:
- Everything is validated first; any problem rejects the whole call (Rejected), nothing is written.
- A real write runs in one transaction under the same advisory lock as /api/sync (4242), so change numbers are
  committed in order and a concurrent app sync is safe.
- Records the RepCount importer created (source <> 'app', ids db-<n>) are never changed or deleted here.
- Weights are kg, distances metres, durations seconds, timestamps UTC.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
import uuid
from datetime import date, datetime, timedelta, timezone
from difflib import SequenceMatcher
from typing import Any, Literal

import psycopg
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import store

LOCK_ID = 4242  # the same advisory lock /api/sync takes
MAX_WORKOUTS_PER_CALL = 25
MAX_ROUTINES_PER_CALL = 25
EARLIEST = datetime(2000, 1, 1, tzinfo=timezone.utc)
SET_TYPE_WORDS = {"warm-up": "warmup", "warm_up": "warmup", "warm up": "warmup", "dropset": "drop", "drop set": "drop",
                  "to failure": "failure", "working": "normal", "work": "normal"}


class Rejected(Exception):
    """Input the server will not store. `errors` is a list of dicts that say where and why, with candidates when useful."""

    def __init__(self, errors: list[dict]):
        super().__init__(errors[0]["error"] if errors else "rejected")
        self.errors = errors


# --- Input models (these become the tools' JSON schemas) ---------------------------------

class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SetIn(_Strict):
    reps: int | None = Field(None, ge=0, le=1000, description="Repetitions.")
    weight_kg: float | None = Field(None, ge=0, le=1000, description="Load in kg. For bodyweight exercises only the ADDED load (0 or omitted = bodyweight alone); for assisted exercises the assistance.")
    rpe: float | None = Field(None, ge=1, le=10, description="Rate of perceived exertion, 1-10.")
    type: Literal["normal", "warmup", "drop", "failure"] = Field("normal", description="normal (working set), warmup, drop (drop set) or failure.")
    duration_s: int | None = Field(None, ge=0, le=86400, description="Seconds, for timed exercises (plank) and cardio.")
    distance_m: float | None = Field(None, ge=0, le=1_000_000, description="Metres, for distance exercises (running, rowing).")
    notes: str | None = Field(None, max_length=1000)

    @field_validator("type", mode="before")
    @classmethod
    def _type(cls, v: Any) -> Any:
        return SET_TYPE_WORDS.get(v.strip().lower(), v.strip().lower()) if isinstance(v, str) else v


class ExerciseIn(_Strict):
    exercise: str = Field(min_length=1, max_length=200, description="Exercise name (or id) as the user calls it; it is matched against the catalog and aliases. Unknown or ambiguous names are rejected, never guessed.")
    sets: list[SetIn] = Field(min_length=1, max_length=60)
    note: str | None = Field(None, max_length=1000)
    superset: str | None = Field(None, max_length=40, description="Give neighbouring exercises the same label (e.g. 'A') to mark them as a superset.")


class WorkoutBody(_Strict):
    started_at: str = Field(max_length=40, description="UTC start, ISO 8601 (2026-03-01T08:30:00Z). No zone means UTC. A bare date (2026-03-01) is allowed and is stored as 12:00 UTC.")
    ended_at: str | None = Field(None, max_length=40, description="UTC end. Give this or duration_minutes: a workout without an end looks 'in progress' in the app.")
    duration_minutes: int | None = Field(None, ge=1, le=1440, description="Alternative to ended_at.")
    name: str | None = Field(None, max_length=200, description="e.g. 'Push day'. Defaults to 'Workout'.")
    notes: str | None = Field(None, max_length=5000)
    bodyweight_kg: float | None = Field(None, ge=20, le=500)
    exercises: list[ExerciseIn] = Field(min_length=1, max_length=40)


class WorkoutIn(WorkoutBody):
    key: str | None = Field(None, max_length=100, description="Your own stable label for this workout (e.g. 'notes-2025-03-01'). Sending the same key again never creates a second copy.")


class RoutineExerciseIn(_Strict):
    exercise: str = Field(min_length=1, max_length=200, description="Exercise name or id (matched like in workouts).")
    sets: int = Field(3, ge=1, le=30, description="Planned working sets.")
    warmup_sets: int = Field(0, ge=0, le=10)
    note: str | None = Field(None, max_length=1000, description="Free text. Routines store no per-set rep or weight targets; put them here (e.g. '5x5 at 100 kg').")
    superset: str | None = Field(None, max_length=40)


class RoutineBody(_Strict):
    name: str = Field(min_length=1, max_length=200)
    notes: str | None = Field(None, max_length=5000)
    target_mode: Literal["latest", "routine"] = Field("latest", description="Where prefilled weights/reps come from when the routine is started: 'latest' = from the last workout.")
    exercises: list[RoutineExerciseIn] = Field(min_length=1, max_length=40)


class RoutineIn(RoutineBody):
    key: str | None = Field(None, max_length=100, description="Your own stable label; the same key never creates a second copy.")


# --- Helpers ------------------------------------------------------------------------------

def norm(text: str) -> str:
    """Case, accents, punctuation and spacing do not matter: 'Pull-ups', 'pull ups' and 'Pull-Ups' are one key."""
    t = unicodedata.normalize("NFKD", text)
    t = "".join(c for c in t if not unicodedata.combining(c)).casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", t).split())


def _tokens(key: str) -> str:
    return " ".join(sorted(w[:-1] if len(w) > 2 and w.endswith("s") and not w.endswith("ss") else w for w in key.split()))


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _stamp(ts: datetime) -> str:
    return store.iso(ts)  # type: ignore[return-value]


def _digest(*parts: str) -> str:
    return hashlib.sha256("\x1f".join(parts).encode()).hexdigest()


def new_uid(kind: str, key: str | None) -> str:
    """`mcp-<hash of key>` for a keyed record (so a re-sent batch finds it again), else `mcp-<random>`."""
    return f"mcp-{_digest(kind, key)[:24]}" if key else f"mcp-{uuid.uuid4().hex[:24]}"


def parse_time(value: str, field: str, errors: list, path: str) -> datetime | None:
    try:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value.strip()):
            ts = datetime.combine(date.fromisoformat(value.strip()), datetime.min.time(), tzinfo=timezone.utc) + timedelta(hours=12)
        else:
            ts = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
            ts = ts.replace(tzinfo=timezone.utc) if ts.tzinfo is None else ts.astimezone(timezone.utc)
    except ValueError:
        errors.append({"where": f"{path}.{field}", "error": f"{field} must be an ISO date or timestamp such as 2026-03-01T08:30:00Z"})
        return None
    if not EARLIEST <= ts <= _now() + timedelta(days=1):
        errors.append({"where": f"{path}.{field}", "error": f"{field} {value} is outside 2000-01-01 .. tomorrow"})
        return None
    return ts


# --- Exercise matching ---------------------------------------------------------------------

class ExerciseIndex:
    """Live exercises by slug, name and alias, matched ignoring case, accents and punctuation."""

    def __init__(self, conn: psycopg.Connection):
        self.info: dict[str, tuple[str, str, str]] = {}  # slug -> (name, category, type)
        self.keys: dict[str, set[str]] = {}  # normalized text -> slugs
        for slug, name, cat, typ in conn.execute("select slug, name, category, exercise_type from exercises where deleted_at is null"):
            self.info[slug] = (name, cat, typ)
            self._add(name, slug)
            self._add(slug, slug)
        for alias, slug in conn.execute(
            "select a.alias, e.slug from exercise_aliases a join exercises e on e.id = a.exercise_id where e.deleted_at is null"
        ):
            self._add(alias, slug)
        self.loose: dict[str, set[str]] = {}
        for k, slugs in self.keys.items():
            self.loose.setdefault(_tokens(k), set()).update(slugs)

    def _add(self, text: str, slug: str) -> None:
        self.keys.setdefault(norm(text), set()).add(slug)

    def label(self, slug: str) -> str:
        return f"{self.info[slug][0]} (id {slug})"

    def candidates(self, text: str, limit: int = 6) -> list[dict]:
        key = norm(text)
        scored: dict[str, float] = {}
        words = set(key.split())
        for k, slugs in self.keys.items():
            r = SequenceMatcher(None, key, k).ratio()
            if key and (key in k or k in key):
                r = max(r, 0.7)
            r = max(r, 0.6 * len(words & set(k.split())) / max(len(words), 1))
            for s in slugs:
                scored[s] = max(scored.get(s, 0), r)
        best = sorted((s for s, r in scored.items() if r >= 0.5), key=lambda s: -scored[s])[:limit]
        return [{"id": s, "name": self.info[s][0], "category": self.info[s][1], "type": self.info[s][2]} for s in best]

    def resolve(self, text: str) -> tuple[str, str]:
        """(slug, how) for a name, or raise LookupError(message, candidates). how is 'exact' or 'close'."""
        key = norm(text)
        if not key:
            raise _NoMatch("The exercise name is empty.", [])
        hit = self.keys.get(key)
        if hit:
            if len(hit) == 1:
                return next(iter(hit)), "exact"
            raise _NoMatch(f"'{text}' is ambiguous: it names more than one exercise.", self._cands(hit))
        loose = self.loose.get(_tokens(key))  # same words in another order, or singular/plural
        if loose:
            if len(loose) == 1:
                return next(iter(loose)), "close"
            raise _NoMatch(f"'{text}' is ambiguous: it is close to more than one exercise.", self._cands(loose))
        ranked = sorted(((SequenceMatcher(None, key, k).ratio(), k) for k in self.keys), reverse=True)
        top = [(r, k) for r, k in ranked if r >= 0.92]
        slugs = {s for _, k in top for s in self.keys[k]}
        if len(slugs) == 1:
            return next(iter(slugs)), "close"
        cands = self._cands(slugs) if slugs else self.candidates(text)
        raise _NoMatch(
            f"No exercise matches '{text}'." if not slugs else f"'{text}' is ambiguous.", cands)

    def _cands(self, slugs: set[str]) -> list[dict]:
        return [{"id": s, "name": self.info[s][0], "category": self.info[s][1], "type": self.info[s][2]} for s in sorted(slugs)[:6]]


class _NoMatch(Exception):
    def __init__(self, message: str, candidates: list[dict]):
        super().__init__(message)
        self.candidates = candidates


def _resolve(index: ExerciseIndex, text: str, where: str, errors: list) -> tuple[str, str] | None:
    try:
        return index.resolve(text)
    except _NoMatch as e:
        errors.append({
            "where": where, "error": str(e), "candidates": e.candidates,
            "what_to_do": "Do not guess. If one of the candidates is right, resend with its exact name or id. If none is, ask the user, "
                          "then call create_exercise (name, category, type) and resend.",
        })
        return None


# --- Building records ------------------------------------------------------------------------

def _round(v: float | None, places: int) -> float | None:
    return None if v is None else round(float(v), places)


def _check_set(s: SetIn, typ: str, where: str, errors: list) -> None:
    if typ == "duration" and not s.duration_s:
        errors.append({"where": where, "error": "this exercise is timed: give duration_s for every set"})
    elif typ == "distance_duration" and not (s.duration_s or s.distance_m):
        errors.append({"where": where, "error": "this is a distance/cardio exercise: give distance_m and/or duration_s"})
    elif typ not in ("duration", "distance_duration") and s.reps is None:
        errors.append({"where": where, "error": f"give reps for every set of a {typ} exercise"})


def build_workout(spec: dict, wid: str, index: ExerciseIndex, path: str, errors: list, routine_id: str | None = None) -> dict | None:
    """The app-shaped workout record (without updatedAt) and a summary, or None with problems appended to errors."""
    n_err = len(errors)
    started = parse_time(spec["started_at"], "started_at", errors, path)
    ended = None
    if spec.get("ended_at"):
        ended = parse_time(spec["ended_at"], "ended_at", errors, path)
    elif spec.get("duration_minutes") and started:
        ended = started + timedelta(minutes=spec["duration_minutes"])
    elif started:
        errors.append({"where": path, "error": "give ended_at or duration_minutes (a workout without an end looks in progress in the app)"})
    if started and ended:
        if ended < started:
            errors.append({"where": f"{path}.ended_at", "error": "ended_at is before started_at"})
        elif ended - started > timedelta(hours=24):
            errors.append({"where": f"{path}.ended_at", "error": "a workout cannot last longer than 24 hours"})

    blocks, resolved, labels = [], [], []
    total_sets = 0
    for bi, ex in enumerate(spec["exercises"]):
        epath = f"{path}.exercises[{bi}]"
        hit = _resolve(index, ex["exercise"], f"{epath}.exercise", errors)
        total_sets += len(ex["sets"])
        if not hit:
            continue
        slug, how = hit
        typ = index.info[slug][2]
        sets = []
        for si, s in enumerate(ex["sets"]):
            _check_set(SetIn(**s), typ, f"{epath}.sets[{si}]", errors)
            item = {"id": f"{wid}-b{bi}-s{si}", "type": s["type"], "weightKg": _round(s.get("weight_kg"), 2), "reps": s.get("reps")}
            for k, v in (("durationS", s.get("duration_s")), ("distanceM", _round(s.get("distance_m"), 1)),
                         ("rpe", _round(s.get("rpe"), 1)), ("notes", s.get("notes"))):
                if v not in (None, ""):
                    item[k] = v
            sets.append(item)
        block = {"id": f"{wid}-b{bi}", "exerciseId": slug, "sets": sets}
        if ex.get("note"):
            block["note"] = ex["note"]
        if ex.get("superset"):
            block["supersetId"] = f"{wid}-ss-{norm(ex['superset']).replace(' ', '-') or 'x'}"
        labels.append(ex.get("superset"))
        blocks.append(block)
        resolved.append({"requested": ex["exercise"], "exercise": index.info[slug][0], "id": slug, "match": how, "sets": len(sets)})
    if total_sets > 300:
        errors.append({"where": path, "error": "more than 300 sets in one workout"})
    _check_superset_adjacent(labels, path, errors)
    if len(errors) > n_err or not started or not ended:
        return None
    record = {"id": wid, "name": spec.get("name") or "Workout", "startedAt": _stamp(started), "endedAt": _stamp(ended),
              "bodyweightKg": _round(spec.get("bodyweight_kg"), 2), "blocks": blocks}
    if spec.get("notes"):
        record["notes"] = spec["notes"]
    if routine_id:
        record["routineId"] = routine_id
    return {"record": record, "resolved": resolved}


def _check_superset_adjacent(labels: list, path: str, errors: list) -> None:
    seen: set[str] = set()
    prev = None
    for lab in labels:
        if lab and lab != prev and lab in seen:
            errors.append({"where": path, "error": f"superset '{lab}' must be on neighbouring exercises"})
        if lab:
            seen.add(lab)
        prev = lab


def working_volume(record: dict) -> float:
    return round(sum((s["weightKg"] or 0) * (s["reps"] or 0) for b in record["blocks"] for s in b["sets"] if s["type"] != "warmup"), 1)


def signature(record: dict) -> tuple:
    """Start time plus every set in order: two workouts with the same signature are the same workout."""
    return (record["startedAt"][:19], tuple(
        (b["exerciseId"], s["type"], s["weightKg"] or 0, s["reps"], s.get("durationS"), s.get("distanceM"))
        for b in record["blocks"] for s in b["sets"]))


def _summary(record: dict, resolved: list) -> dict:
    sets = sum(len(b["sets"]) for b in record["blocks"])
    return {"id": record["id"], "name": record["name"], "started_at": record["startedAt"], "ended_at": record["endedAt"],
            "exercises": resolved, "sets": sets, "volume_kg": working_volume(record)}


def _stamped(record: dict, now: datetime) -> dict:
    return {**record, "updatedAt": _stamp(now)}


def _put(conn: psycopg.Connection, kind: str, record: dict, now: datetime) -> None:
    if store.apply_change(conn, {"kind": kind, "id": record["id"], "deleted": False, "data": _stamped(record, now)}) != "applied":
        raise Rejected([{"where": kind, "error": "the server holds a newer version of this record; try again"}])


def _begin(conn: psycopg.Connection, dry_run: bool) -> None:
    if dry_run:
        conn.execute("set transaction read only")
    else:
        conn.execute("select pg_advisory_xact_lock(%s)", (LOCK_ID,))


def _raise(errors: list) -> None:
    if errors:
        raise Rejected(errors)


def _existing_uids(conn, table_key: str, uids: list[str]) -> dict[str, bool]:
    """uid -> deleted? for ids that already exist (sessions or routines)."""
    table, key = ("sessions", "uid") if table_key == "workout" else ("routines", "uid")
    return {u: d is not None for u, d in conn.execute(f"select {key}, deleted_at from {table} where {key} = any(%s)", (uids,))}


# --- Workouts ------------------------------------------------------------------------------------

def create_workouts(conn: psycopg.Connection, specs: list[dict], dry_run: bool, allow_duplicate: bool) -> dict:
    if not 1 <= len(specs) <= MAX_WORKOUTS_PER_CALL:
        raise Rejected([{"where": "workouts", "error": f"send 1 to {MAX_WORKOUTS_PER_CALL} workouts per call"}])
    now = _now()
    with conn.transaction():
        _begin(conn, dry_run)
        index = ExerciseIndex(conn)
        errors: list[dict] = []
        built: list[tuple[int, dict, list]] = []
        keys_seen: dict[str, int] = {}
        for i, spec in enumerate(specs):
            key = spec.get("key")
            wid = new_uid("workout", key)
            if key:
                if key in keys_seen:
                    errors.append({"where": f"workouts[{i}].key", "error": f"key '{key}' is used twice in this call (also workouts[{keys_seen[key]}])"})
                keys_seen[key] = i
            b = build_workout(spec, wid, index, f"workouts[{i}]", errors)
            if b:
                built.append((i, b["record"], b["resolved"]))
        _raise(errors)

        existing = _existing_uids(conn, "workout", [r["id"] for _, r, _ in built])
        starts = list({r["startedAt"] for _, r, _ in built})
        same_start: dict[str, set] = {}
        if starts:
            uids = [u for (u,) in conn.execute(
                "select uid from sessions where deleted_at is null and started_at = any(%s::timestamptz[])", (starts,))]
            for w in store.read_workouts(conn, uids):
                same_start.setdefault(w["startedAt"][:19], set()).add((w["id"], signature(w)))

        created, skipped = [], []
        batch_sigs: dict[tuple, int] = {}
        for i, record, resolved in built:
            if record["id"] in existing:
                gone = existing[record["id"]]
                if gone:
                    errors.append({"where": f"workouts[{i}].key", "error": "this key belonged to a workout that was deleted; use a new key"})
                else:
                    skipped.append({"index": i, "reason": "key already used: this workout was created before", "existing_id": record["id"]})
                continue
            sig = signature(record)
            dup = next((u for u, s in same_start.get(sig[0], ()) if s == sig), None)
            if not allow_duplicate and (dup or sig in batch_sigs):
                skipped.append({"index": i, "reason": "identical workout (same start time and sets) already exists; pass allow_duplicate=true to add it anyway",
                                "existing_id": dup or built_id(created, batch_sigs[sig])})
                continue
            batch_sigs[sig] = i
            created.append({"index": i, "record": record, "resolved": resolved})
        _raise(errors)

        if not dry_run:
            for c in created:
                _put(conn, "workout", c["record"], now)
    out = [{"index": c["index"], **_summary(c["record"], c["resolved"])} for c in created]
    return {"dry_run": dry_run, "written": not dry_run and bool(created), "created": out, "skipped": skipped,
            "totals": {"workouts": len(out), "sets": sum(o["sets"] for o in out), "volume_kg": round(sum(o["volume_kg"] for o in out), 1)},
            "next": "Dry run only: nothing was written. Show this to the user and, once confirmed, call again with dry_run=false." if dry_run else
                    "Written. The web app shows these at its next sync."}


def built_id(created: list, index: int) -> str | None:
    return next((c["record"]["id"] for c in created if c["index"] == index), None)


def _editable_workout(conn: psycopg.Connection, workout_id: str) -> dict:
    row = conn.execute("select source, deleted_at, routine_uid from sessions where uid = %s", (workout_id,)).fetchone()
    if not row or row[1] is not None:
        raise Rejected([{"where": "workout_id", "error": f"No workout with id '{workout_id}'. Use list_workouts to find ids."}])
    if row[0] != "app" or workout_id.startswith("db-"):
        raise Rejected([{"where": "workout_id", "error": "This workout came from the RepCount import. Claude may not change or delete imported history; "
                                                          "edit it in the web app if needed."}])
    return {"routine_uid": row[2]}


def update_workout(conn: psycopg.Connection, workout_id: str, spec: dict, dry_run: bool) -> dict:
    now = _now()
    with conn.transaction():
        _begin(conn, dry_run)
        keep = _editable_workout(conn, workout_id)
        before = store.read_workouts(conn, [workout_id])[0]
        errors: list[dict] = []
        b = build_workout(spec, workout_id, ExerciseIndex(conn), "workout", errors, keep["routine_uid"])
        _raise(errors)
        if not dry_run:
            _put(conn, "workout", b["record"], now)
    old = _summary(before, [])
    old.pop("exercises")
    return {"dry_run": dry_run, "written": not dry_run, "replaced": old, "new": _summary(b["record"], b["resolved"]),
            "next": "Dry run only: nothing was written." if dry_run else "Replaced. The web app shows the change at its next sync."}


def delete_workout(conn: psycopg.Connection, workout_id: str, confirm: bool) -> dict:
    with conn.transaction():
        _begin(conn, False)
        _editable_workout(conn, workout_id)
        w = store.read_workouts(conn, [workout_id])[0]
        info = {"id": workout_id, "name": w["name"], "started_at": w["startedAt"], "sets": sum(len(b["sets"]) for b in w["blocks"])}
        if not confirm:
            raise Rejected([{"where": "confirm", "error": "Not deleted. Deleting is permanent (other devices receive a tombstone). Tell the user what "
                                                         "would be deleted, and only after they agree call again with confirm=true.", "would_delete": info}])
        store.apply_change(conn, {"kind": "workout", "id": workout_id, "deleted": True})
    return {"deleted": info}


# --- Routines --------------------------------------------------------------------------------------

def build_routine(spec: dict, rid: str, index: ExerciseIndex, path: str, errors: list, position: int) -> dict | None:
    n_err = len(errors)
    items, resolved, labels = [], [], []
    for i, ex in enumerate(spec["exercises"]):
        hit = _resolve(index, ex["exercise"], f"{path}.exercises[{i}].exercise", errors)
        if not hit:
            continue
        slug, how = hit
        item = {"id": f"{rid}-e{i}", "exerciseId": slug, "warmupSets": ex["warmup_sets"], "sets": ex["sets"]}
        if ex.get("note"):
            item["note"] = ex["note"]
        if ex.get("superset"):
            item["supersetId"] = f"{rid}-ss-{norm(ex['superset']).replace(' ', '-') or 'x'}"
        labels.append(ex.get("superset"))
        items.append(item)
        resolved.append({"requested": ex["exercise"], "exercise": index.info[slug][0], "id": slug, "match": how, "sets": ex["sets"], "warmup_sets": ex["warmup_sets"]})
    _check_superset_adjacent(labels, path, errors)
    if len(errors) > n_err:
        return None
    record = {"id": rid, "name": spec["name"].strip(), "targetMode": spec["target_mode"], "position": position, "exercises": items}
    if spec.get("notes"):
        record["notes"] = spec["notes"]
    return {"record": record, "resolved": resolved}


def _routine_sig(record: dict) -> tuple:
    return (norm(record["name"]), tuple((e["exerciseId"], e["sets"], e["warmupSets"]) for e in record["exercises"]))


def _routine_summary(record: dict, resolved: list) -> dict:
    return {"id": record["id"], "name": record["name"], "target_mode": record["targetMode"], "exercises": resolved}


def create_routines(conn: psycopg.Connection, specs: list[dict], dry_run: bool, allow_duplicate: bool) -> dict:
    if not 1 <= len(specs) <= MAX_ROUTINES_PER_CALL:
        raise Rejected([{"where": "routines", "error": f"send 1 to {MAX_ROUTINES_PER_CALL} routines per call"}])
    now = _now()
    with conn.transaction():
        _begin(conn, dry_run)
        index = ExerciseIndex(conn)
        position = conn.execute("select coalesce(max(position), -1) + 1 from routines where deleted_at is null").fetchone()[0]
        errors: list[dict] = []
        built, keys_seen = [], {}
        for i, spec in enumerate(specs):
            key = spec.get("key")
            if key:
                if key in keys_seen:
                    errors.append({"where": f"routines[{i}].key", "error": f"key '{key}' is used twice in this call"})
                keys_seen[key] = i
            b = build_routine(spec, new_uid("routine", key), index, f"routines[{i}]", errors, position + len(built))
            if b:
                built.append((i, b["record"], b["resolved"]))
        _raise(errors)

        existing = _existing_uids(conn, "routine", [r["id"] for _, r, _ in built])
        live_sigs = {}
        for uid, doc in conn.execute("select uid, doc from routines where deleted_at is null"):
            live_sigs[_routine_sig({"name": doc.get("name", ""), "exercises": doc.get("exercises", [])})] = uid
        created, skipped, batch = [], [], {}
        for i, record, resolved in built:
            if record["id"] in existing:
                if existing[record["id"]]:
                    errors.append({"where": f"routines[{i}].key", "error": "this key belonged to a routine that was deleted; use a new key"})
                else:
                    skipped.append({"index": i, "reason": "key already used: this routine was created before", "existing_id": record["id"]})
                continue
            sig = _routine_sig(record)
            if not allow_duplicate and (sig in live_sigs or sig in batch):
                skipped.append({"index": i, "reason": "a routine with the same name and exercises exists; pass allow_duplicate=true to add it anyway",
                                "existing_id": live_sigs.get(sig) or batch[sig]})
                continue
            batch[sig] = record["id"]
            created.append({"index": i, "record": record, "resolved": resolved})
        _raise(errors)
        if not dry_run:
            for c in created:
                _put(conn, "routine", c["record"], now)
    out = [{"index": c["index"], **_routine_summary(c["record"], c["resolved"])} for c in created]
    return {"dry_run": dry_run, "written": not dry_run and bool(created), "created": out, "skipped": skipped, "totals": {"routines": len(out)},
            "next": "Dry run only: nothing was written. Show this to the user and, once confirmed, call again with dry_run=false." if dry_run else
                    "Written. The web app shows these at its next sync."}


def _routine_row(conn: psycopg.Connection, routine_id: str) -> tuple[dict, int]:
    row = conn.execute("select doc, position from routines where uid = %s and deleted_at is null", (routine_id,)).fetchone()
    if not row:
        raise Rejected([{"where": "routine_id", "error": f"No routine with id '{routine_id}'. Use list_routines to find ids."}])
    return row


def update_routine(conn: psycopg.Connection, routine_id: str, spec: dict, dry_run: bool) -> dict:
    now = _now()
    with conn.transaction():
        _begin(conn, dry_run)
        old, position = _routine_row(conn, routine_id)
        errors: list[dict] = []
        b = build_routine(spec, routine_id, ExerciseIndex(conn), "routine", errors, position)
        _raise(errors)
        if not dry_run:
            _put(conn, "routine", b["record"], now)
    return {"dry_run": dry_run, "written": not dry_run, "replaced": {"name": old.get("name"), "exercises": len(old.get("exercises", []))},
            "new": _routine_summary(b["record"], b["resolved"]),
            "next": "Dry run only: nothing was written." if dry_run else "Replaced. The web app shows the change at its next sync."}


def delete_routine(conn: psycopg.Connection, routine_id: str, confirm: bool) -> dict:
    with conn.transaction():
        _begin(conn, False)
        doc, _ = _routine_row(conn, routine_id)
        info = {"id": routine_id, "name": doc.get("name"), "exercises": len(doc.get("exercises", []))}
        if not confirm:
            raise Rejected([{"where": "confirm", "error": "Not deleted. Tell the user what would be deleted, and only after they agree call again with confirm=true.",
                             "would_delete": info}])
        store.apply_change(conn, {"kind": "routine", "id": routine_id, "deleted": True})
    return {"deleted": info}


# --- Custom exercises ---------------------------------------------------------------------------------

def slugify(name: str) -> str:
    return norm(name).replace(" ", "-")[:80] or "exercise"


def create_exercise(conn: psycopg.Connection, name: str, category: str, type_: str, unilateral: bool, notes: str | None, dry_run: bool) -> dict:
    now = _now()
    name = " ".join(name.split())
    with conn.transaction():
        _begin(conn, dry_run)
        index = ExerciseIndex(conn)
        errors: list[dict] = []
        if type_ not in store.EXERCISE_TYPES:
            errors.append({"where": "type", "error": f"type must be one of {sorted(store.EXERCISE_TYPES)}"})
        cats = {cid: cname for cid, cname in conn.execute("select id, name from categories where deleted_at is null")}
        cat = next((cid for cid, cname in cats.items() if norm(cid) == norm(category) or norm(cname) == norm(category)), None)
        if cat is None:
            errors.append({"where": "category", "error": f"unknown category '{category}'", "valid_categories": sorted(cats)})
        try:  # a name that already matches (exactly or closely) must not be created a second time
            slug_hit, _ = index.resolve(name)
            errors.append({"where": "name", "error": f"'{name}' already exists as {index.label(slug_hit)}", "candidates": index._cands({slug_hit}),
                           "what_to_do": "Use the existing exercise's name or id instead of creating a new one."})
        except _NoMatch as e:
            if "ambiguous" in str(e):
                errors.append({"where": "name", "error": str(e), "candidates": e.candidates})
        _raise(errors)
        close = index.candidates(name, 4)
        slug = slugify(name)
        taken = set(index.info) | {s for (s,) in conn.execute("select slug from exercises where slug like %s", (slug + "%",))}
        base, n = slug, 2
        while slug in taken:
            slug, n = f"{base}-{n}", n + 1
        record = {"id": slug, "name": name, "category": cat, "type": type_, "isBodyweight": type_ in ("bodyweight_reps", "assisted_bodyweight", "reps_only")}
        if unilateral:
            record["unilateral"] = True
        if notes:
            record["notes"] = notes
        if not dry_run:
            _put(conn, "exercise", record, now)
    return {"dry_run": dry_run, "written": not dry_run, "exercise": {k: record[k] for k in ("id", "name", "category", "type")},
            "similar_existing": close, "next": "Dry run only: nothing was written." if dry_run else "Created. Use its name or id in create_workouts / create_routines."}
