from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

import pytest

from personal_os.catalog import alias_map, load_catalog
from personal_os.importers import repcount

FIXTURE = Path(__file__).parent / "fixtures" / "repcount_sample.csv"


@pytest.fixture(scope="module")
def result():
    return repcount.parse(FIXTURE)


@pytest.mark.parametrize(
    "note, expected",
    [("Rpe8.5", "8.5"), ("RPE 9", "9"), ("rpe85", "8.5"), ("Roe9.5", "9.5"), ("Rpe8, mehet 85", "8"),
     ("Rpe8,5", "8.5"), ("Mehet 80", None), ("", None), ("Rpe12", None)],
)
def test_parse_rpe(note, expected):
    assert repcount.parse_rpe(note) == (Decimal(expected) if expected else None)


def test_sessions_sorted_and_utc(result):
    winter, summer = result.sessions
    assert winter.source_key == "2025-01-10 18:00"
    assert winter.started_at == datetime(2025, 1, 10, 17, 0, tzinfo=timezone.utc)  # CET = UTC+1
    assert summer.started_at == datetime(2025, 7, 1, 16, 0, tzinfo=timezone.utc)  # CEST = UTC+2
    assert summer.ended_at == datetime(2025, 7, 1, 17, 10, tzinfo=timezone.utc)


def test_identical_sets_are_kept_with_positions(result):
    squats = [s for s in result.sessions[1].sets if s.exercise_name == "Squat"]
    assert [s.position for s in squats] == [1, 2, 3]
    assert [s.rpe for s in squats] == [Decimal("8.5"), None, Decimal("9")]


def test_placeholder_skipped_and_positions_contiguous(result):
    assert [(s.exercise, s.reason) for s in result.skipped] == [("Bench Press", "0 kg x 0 reps placeholder")]
    winter = result.sessions[0]
    assert [s.position for s in winter.sets] == [1, 2, 3]
    assert winter.sets[0].weight_kg == Decimal("82.5")


def test_suspicious_rows_flagged(result):
    flagged = {s.exercise_name: s.review_reasons for s in result.sets if s.needs_review}
    assert flagged == {
        "Cabel Lateral Raise": ["missing weight"],
        "Dumbbell Bicep Curl": ["more than 50 reps, likely a typo"],
    }


def test_bodyweight_zero_is_not_flagged(result):
    pull_up = next(s for s in result.sets if s.exercise_name == "Pull Up")
    assert pull_up.weight_kg == 0 and not pull_up.needs_review


def test_hash_is_stable_and_detects_edits(tmp_path, result):
    again = repcount.parse(FIXTURE)
    assert [s.source_hash for s in again.sessions] == [s.source_hash for s in result.sessions]
    edited = tmp_path / "edited.csv"
    edited.write_text(FIXTURE.read_text(encoding="utf-8").replace("82.5;8", "85;8"), encoding="utf-8")
    changed = repcount.parse(edited)
    assert changed.sessions[0].source_hash != result.sessions[0].source_hash
    assert changed.sessions[1].source_hash == result.sessions[1].source_hash


def test_all_fixture_names_map_to_catalog(result):
    assert repcount.unmapped_exercises(result, set(alias_map(load_catalog()))) == {}


def test_unknown_exercise_reported(result):
    assert repcount.unmapped_exercises(result, {"squat"}) .keys() >= {"Pull Up", "Bench Press"}


def test_rejects_other_csv(tmp_path):
    other = tmp_path / "other.csv"
    other.write_text("a;b\n1;2\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Not a RepCount export"):
        repcount.parse(other)
