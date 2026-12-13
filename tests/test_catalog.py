import pytest

from personal_os.catalog import Exercise, alias_map, load_catalog, normalize_alias, validate


def test_catalog_is_valid():
    exercises = load_catalog()
    assert len(exercises) >= 37
    assert alias_map(exercises)["cabel lateral raise"] == "cable-lateral-raise"


def test_variants_point_to_base():
    by_slug = {e.slug: e for e in load_catalog()}
    assert by_slug["squat-pause"].variant_of == "squat"
    assert by_slug["deadlift-pause"].variant_of == "deadlift"


def test_normalize_alias():
    assert normalize_alias("  Front   SQUAT ") == "front squat"


def test_duplicate_alias_rejected():
    with pytest.raises(ValueError, match="alias"):
        validate([Exercise("a", "A", "legs", aliases=("x",)), Exercise("b", "B", "legs", aliases=("X",))])
