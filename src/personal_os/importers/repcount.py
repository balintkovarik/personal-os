"""Import a RepCount CSV export (Statistics tab -> export).

Format: semicolon-separated UTF-8, one row per set, newest workout first; within a workout,
rows are in the order they were logged. Timestamps are local time without a zone.

Safe to run again:
- A workout is identified by its local start time (source_key).
- A set is identified by its position within the workout: identical rows (e.g. 3 x 12 at 50 kg)
  are real repeated sets, so row content cannot identify a set.
- Each workout stores a hash of its source rows. On re-import an unchanged workout is skipped;
  a changed one (edited in RepCount) has its RepCount sets replaced in one transaction.
- Workouts missing from a later export are reported, never deleted.
- Workouts deleted or edited in the web app are left alone: the app's version wins.
"""

import csv
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from zoneinfo import ZoneInfo

import psycopg

from ..catalog import normalize_alias
from ..config import LOCAL_TZ

SOURCE = "repcount"
# Bump when parsing rules change, so every workout is rewritten on the next import.
PARSER_VERSION = "1"
REQUIRED_COLUMNS = {"Workout Start", "Workout End", "Exercise", "Weight", "Reps", "Notes", "Name"}
MAX_PLAUSIBLE_REPS = 50

# "Rpe8.5", "RPE 9", "rpe85" (= 8.5), and the typo "Roe9".
_RPE_RE = re.compile(r"\br[po]e\s*(\d{1,2}(?:[.,]\d)?)", re.IGNORECASE)


def parse_rpe(note: str) -> Decimal | None:
    m = _RPE_RE.search(note or "")
    if not m:
        return None
    raw = m.group(1).replace(",", ".")
    value = Decimal(raw)
    if "." not in raw and len(raw) == 2 and value > 10 and raw.endswith("5"):  # "Rpe85" means 8.5
        value = value / 10
    return value if Decimal(1) <= value <= Decimal(10) else None


def _number(value: str, kind: type) -> Decimal | int | None:
    value = (value or "").strip().replace(",", ".")
    if value == "":
        return None
    try:
        return int(value) if kind is int else Decimal(value)
    except (ValueError, InvalidOperation):
        raise ValueError(f"not a number: {value!r}") from None


def _to_utc(local: str, tz: ZoneInfo) -> datetime:
    return datetime.strptime(local.strip(), "%Y-%m-%d %H:%M").replace(tzinfo=tz).astimezone(ZoneInfo("UTC"))


@dataclass
class ParsedSet:
    position: int
    exercise_name: str
    weight_kg: Decimal | None
    reps: int | None
    rpe: Decimal | None
    notes: str | None
    review_reasons: list[str]

    @property
    def needs_review(self) -> bool:
        return bool(self.review_reasons)


@dataclass
class ParsedSession:
    source_key: str
    started_at: datetime
    ended_at: datetime
    name: str | None
    source_hash: str
    sets: list[ParsedSet] = field(default_factory=list)


@dataclass
class SkippedRow:
    line: int
    workout: str
    exercise: str
    reason: str


@dataclass
class ParseResult:
    sessions: list[ParsedSession]
    skipped: list[SkippedRow]
    rows_read: int

    @property
    def sets(self) -> list[ParsedSet]:
        return [s for sess in self.sessions for s in sess.sets]

    def exercise_names(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for s in self.sets:
            counts[s.exercise_name] = counts.get(s.exercise_name, 0) + 1
        return counts


def parse(path: Path, tz: ZoneInfo = LOCAL_TZ) -> ParseResult:
    with path.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f, delimiter=";")
        missing = REQUIRED_COLUMNS - set(reader.fieldnames or [])
        if missing:
            raise ValueError(f"Not a RepCount export: missing columns {sorted(missing)}")
        rows = [(i, row) for i, row in enumerate(reader, start=2)]  # line 1 is the header

    groups: dict[str, list[tuple[int, dict]]] = {}
    for line, row in rows:
        key = row["Workout Start"].strip()
        if not key:
            raise ValueError(f"line {line}: empty Workout Start")
        groups.setdefault(key, []).append((line, row))

    sessions, skipped = [], []
    for key, grouped in groups.items():
        first = grouped[0][1]
        for line, row in grouped:
            if row["Workout End"].strip() != first["Workout End"].strip() or row["Name"] != first["Name"]:
                raise ValueError(f"line {line}: workout {key} has inconsistent end time or name")

        digest = hashlib.sha256(PARSER_VERSION.encode())
        for _, row in grouped:
            digest.update(json.dumps(row, sort_keys=True, ensure_ascii=False).encode())

        session = ParsedSession(
            source_key=key,
            started_at=_to_utc(key, tz),
            ended_at=_to_utc(first["Workout End"], tz),
            name=first["Name"].strip() or None,
            source_hash=digest.hexdigest(),
        )
        for line, row in grouped:
            exercise = row["Exercise"].strip()
            try:
                weight = _number(row["Weight"], Decimal)
                reps = _number(row["Reps"], int)
            except ValueError as e:
                raise ValueError(f"line {line}: {e}") from None
            if weight == 0 and reps == 0:
                skipped.append(SkippedRow(line, key, exercise, "0 kg x 0 reps placeholder"))
                continue
            reasons = []
            if weight is None:
                reasons.append("missing weight")
            if reps is None:
                reasons.append("missing reps")
            elif reps > MAX_PLAUSIBLE_REPS:
                reasons.append(f"more than {MAX_PLAUSIBLE_REPS} reps, likely a typo")
            note = row["Notes"].strip() or None
            session.sets.append(
                ParsedSet(
                    position=len(session.sets) + 1,
                    exercise_name=exercise,
                    weight_kg=weight,
                    reps=reps,
                    rpe=parse_rpe(note or ""),
                    notes=note,
                    review_reasons=reasons,
                )
            )
        if session.sets:
            sessions.append(session)
    sessions.sort(key=lambda s: s.started_at)
    return ParseResult(sessions=sessions, skipped=skipped, rows_read=len(rows))


def unmapped_exercises(result: ParseResult, aliases: set[str]) -> dict[str, int]:
    """Exercise names (with set counts) that no catalog alias matches."""
    return {n: c for n, c in result.exercise_names().items() if normalize_alias(n) not in aliases}


class UnmappedExercises(Exception):
    def __init__(self, names: dict[str, int]):
        self.names = names
        super().__init__(f"{len(names)} exercise name(s) are not in catalog/exercises.toml")


def _write_sets(conn: psycopg.Connection, session_id: int, sets: list[ParsedSet], ids: dict[str, int]) -> None:
    """Insert sets in order; consecutive sets of the same exercise share one block."""
    block_id, last_exercise, block_pos = None, None, -1
    for s in sets:
        exercise_id = ids[normalize_alias(s.exercise_name)]
        if exercise_id != last_exercise:
            block_pos += 1
            block_id = conn.execute(
                "insert into blocks (session_id, uid, position, exercise_id) values (%s, %s, %s, %s) returning id",
                (session_id, f"db-{session_id}-{block_pos}", block_pos, exercise_id),
            ).fetchone()[0]
            last_exercise = exercise_id
        conn.execute(
            """insert into sets (session_id, block_id, exercise_id, position, weight_kg, reps, rpe, notes,
                                 needs_review, review_reason, source)
               values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (session_id, block_id, exercise_id, s.position, s.weight_kg, s.reps, s.rpe, s.notes,
             s.needs_review, "; ".join(s.review_reasons) or None, SOURCE),
        )


def load(conn: psycopg.Connection, result: ParseResult, file_name: str, file_sha256: str) -> dict:
    """Write a parsed export in one transaction. Raises UnmappedExercises before writing anything."""
    from ..db import alias_ids

    ids = alias_ids(conn)
    unmapped = unmapped_exercises(result, set(ids))
    if unmapped:
        raise UnmappedExercises(unmapped)

    stats = dict(
        rows_read=result.rows_read, rows_skipped=len(result.skipped), sessions_new=0,
        sessions_updated=0, sessions_unchanged=0, sets_written=0, sets_flagged=0,
    )
    with conn.transaction():
        run_id = conn.execute(
            "insert into import_runs (source, file_name, file_sha256) values (%s, %s, %s) returning id",
            (SOURCE, file_name, file_sha256),
        ).fetchone()[0]
        existing = {
            key: (sid, h, locked)
            for sid, key, h, locked in conn.execute(
                """select id, source_key, source_hash, deleted_at is not null or edited_in_app
                   from sessions where source = %s""",
                (SOURCE,),
            )
        }
        stats["sessions_kept_app_version"] = 0
        for sess in result.sessions:
            found = existing.pop(sess.source_key, None)
            if found and found[2]:
                stats["sessions_kept_app_version"] += 1
                continue
            if found and found[1] == sess.source_hash:
                stats["sessions_unchanged"] += 1
                continue
            if found:
                session_id = found[0]
                conn.execute(
                    """update sessions set started_at = %s, ended_at = %s, name = %s, source_hash = %s,
                       import_run_id = %s, updated_at = now() where id = %s""",
                    (sess.started_at, sess.ended_at, sess.name, sess.source_hash, run_id, session_id),
                )
                conn.execute("delete from blocks where session_id = %s", (session_id,))
                stats["sessions_updated"] += 1
            else:
                session_id = conn.execute(
                    """insert into sessions (started_at, ended_at, name, source, source_key, source_hash, import_run_id)
                       values (%s, %s, %s, %s, %s, %s, %s) returning id""",
                    (sess.started_at, sess.ended_at, sess.name, SOURCE, sess.source_key, sess.source_hash, run_id),
                ).fetchone()[0]
                stats["sessions_new"] += 1
            _write_sets(conn, session_id, sess.sets, ids)
            stats["sets_written"] += len(sess.sets)
            stats["sets_flagged"] += sum(s.needs_review for s in sess.sets)
        stats["sessions_missing_from_file"] = sorted(existing)
        conn.execute(
            "update import_runs set finished_at = now(), stats = %s where id = %s",
            (json.dumps(stats), run_id),
        )
    return stats
