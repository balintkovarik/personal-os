"""Database round trip. Runs only when POS_TEST_DATABASE_URL points at a throwaway database."""

import os
from pathlib import Path

import pytest

from personal_os import reports
from personal_os.importers import repcount

URL = os.environ.get("POS_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="POS_TEST_DATABASE_URL not set")
FIXTURE = Path(__file__).parent / "fixtures" / "repcount_sample.csv"


@pytest.fixture
def conn():
    from personal_os.db import connect, migrate, sync_catalog

    with connect(URL) as c:
        c.execute("drop schema public cascade; create schema public")
        c.commit()
        migrate(c)
        with c.transaction():
            sync_catalog(c)
        yield c


def count(conn, table):
    return conn.execute(f"select count(*) from {table}").fetchone()[0]


def test_import_twice_no_duplicates(conn):
    first = repcount.load(conn, repcount.parse(FIXTURE), "a.csv", "x")
    assert (first["sessions_new"], first["sets_written"], first["sets_flagged"]) == (2, 8, 2)
    second = repcount.load(conn, repcount.parse(FIXTURE), "a.csv", "x")
    assert (second["sessions_new"], second["sessions_unchanged"], second["sets_written"]) == (0, 2, 0)
    assert (count(conn, "sessions"), count(conn, "sets")) == (2, 8)


def test_edited_workout_is_replaced(conn, tmp_path):
    repcount.load(conn, repcount.parse(FIXTURE), "a.csv", "x")
    edited = tmp_path / "e.csv"
    edited.write_text(FIXTURE.read_text(encoding="utf-8").replace("82.5;8", "85;8"), encoding="utf-8")
    stats = repcount.load(conn, repcount.parse(edited), "e.csv", "y")
    assert (stats["sessions_updated"], stats["sessions_unchanged"]) == (1, 1)
    assert count(conn, "sets") == 8
    assert conn.execute("select max(weight_kg) from sets s join exercises e on e.id = s.exercise_id "
                        "where e.slug = 'bench-press'").fetchone()[0] == 85


def test_unmapped_writes_nothing(conn, tmp_path):
    bad = tmp_path / "bad.csv"
    bad.write_text(FIXTURE.read_text(encoding="utf-8").replace('"Squat (pause)"', '"Zercher"'), encoding="utf-8")
    with pytest.raises(repcount.UnmappedExercises):
        repcount.load(conn, repcount.parse(bad), "bad.csv", "z")
    assert count(conn, "sessions") == 0


def test_reports_exclude_flagged(conn):
    repcount.load(conn, repcount.parse(FIXTURE), "a.csv", "x")
    out = reports.prs(conn)
    assert "Dumbbell Curl" not in out  # its only set is flagged (173 reps)
    assert "Squat " in out and "Pause Squat" in out
    assert "173" in reports.review(conn)


def test_export_matches_web_format(conn):
    from personal_os.export import export_training

    repcount.load(conn, repcount.parse(FIXTURE), "a.csv", "x")
    data = export_training(conn)
    assert data["format"] == "personal-os/training" and data["version"] == 2
    summer = data["workouts"][-1]
    assert summer["startedAt"] == "2025-07-01T16:00:00.000Z"
    assert [b["exerciseId"] for b in summer["blocks"]] == ["squat", "pull-up", "cable-lateral-raise"]
    assert [s["weightKg"] for s in summer["blocks"][0]["sets"]] == [100.0, 100.0, 100.0]
    assert summer["blocks"][0]["sets"][0]["rpe"] == 8.5
    assert summer["blocks"][2]["sets"][0].get("needsReview") is True
    assert {e["id"] for e in data["exercises"]} >= {"squat", "squat-pause"}
    assert next(e for e in data["exercises"] if e["id"] == "squat-pause")["variantOf"] == "squat"


def test_migration_groups_existing_sets_into_blocks():
    """Data imported before migration 0002 gets blocks: consecutive sets of one exercise per block."""
    from personal_os.config import MIGRATIONS_DIR
    from personal_os.db import connect, migrate

    with connect(URL) as c:
        c.execute("drop schema public cascade; create schema public")
        c.execute("create table schema_migrations (version text primary key, applied_at timestamptz not null default now())")
        c.execute((MIGRATIONS_DIR / "0001_init.sql").read_text())
        c.execute("insert into schema_migrations values ('0001_init')")
        c.execute("insert into exercises (slug, name, category, is_bodyweight) values ('a', 'A', 'legs', false), ('b', 'B', 'grip', true)")
        sid = c.execute("insert into sessions (started_at, source) values (now(), 'repcount') returning id").fetchone()[0]
        for pos, ex in enumerate(["a", "a", "b", "a"], start=1):
            c.execute("insert into sets (session_id, exercise_id, position, weight_kg, reps) "
                      "select %s, id, %s, 10, 5 from exercises where slug = %s", (sid, pos, ex))
        c.execute("insert into runs (started_at, duration_s, distance_m, avg_hr, source) values (now(), 1800, 5000, 150, 'old')")
        c.commit()
        assert migrate(c) == ["0002_app_sync", "0003_mcp_oauth", "0004_set_prefilled", "0005_run_plans"]
        # A run stored before 0005 keeps its data and gets an app id.
        rid, uid, dist, moving = c.execute("select id, uid, distance_m, duration_s from runs").fetchone()
        assert (uid, float(dist), moving) == (f"db-run-{rid}", 5000.0, 1800)
        blocks = c.execute("select b.uid, b.position, e.slug, count(s.id) from blocks b join exercises e on e.id = b.exercise_id "
                           "join sets s on s.block_id = b.id group by 1, 2, 3 order by 2").fetchall()
        assert blocks == [(f"db-{sid}-0", 0, "a", 2), (f"db-{sid}-1", 1, "b", 1), (f"db-{sid}-2", 2, "a", 1)]
        assert c.execute("select uid from sessions").fetchone()[0] == f"db-{sid}"
        assert c.execute("select exercise_type from exercises where slug = 'b'").fetchone()[0] == "bodyweight_reps"
        assert c.execute("select name from categories where id = 'grip'").fetchone()[0] == "Grip"
