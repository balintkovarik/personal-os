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
