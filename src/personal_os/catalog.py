"""The master exercise list (catalog/exercises.toml)."""

import tomllib
from dataclasses import dataclass, field
from pathlib import Path

from .config import CATALOG_FILE

CATEGORIES = {"legs", "back", "chest", "shoulders", "triceps", "biceps", "abs", "full-body", "cardio", "other"}


def normalize_alias(name: str) -> str:
    """Lower-case and collapse whitespace, so 'Front  squat' and 'front squat' match."""
    return " ".join(name.lower().split())


@dataclass(frozen=True)
class Exercise:
    slug: str
    name: str
    category: str
    bodyweight: bool = False
    variant_of: str | None = None
    aliases: tuple[str, ...] = field(default_factory=tuple)


def load_catalog(path: Path = CATALOG_FILE) -> list[Exercise]:
    with path.open("rb") as f:
        raw = tomllib.load(f)
    exercises = [
        Exercise(
            slug=e["slug"],
            name=e["name"],
            category=e["category"],
            bodyweight=e.get("bodyweight", False),
            variant_of=e.get("variant_of"),
            aliases=tuple(e.get("aliases", [])),
        )
        for e in raw.get("exercise", [])
    ]
    validate(exercises)
    return exercises


def validate(exercises: list[Exercise]) -> None:
    errors = []
    slugs = [e.slug for e in exercises]
    for s in {s for s in slugs if slugs.count(s) > 1}:
        errors.append(f"duplicate slug: {s}")
    seen: dict[str, str] = {}
    for e in exercises:
        if e.category not in CATEGORIES:
            errors.append(f"{e.slug}: unknown category {e.category!r}")
        if e.variant_of and e.variant_of not in slugs:
            errors.append(f"{e.slug}: variant_of {e.variant_of!r} does not exist")
        if e.variant_of == e.slug:
            errors.append(f"{e.slug}: cannot be a variant of itself")
        for a in (e.name, *e.aliases):
            key = normalize_alias(a)
            if key in seen and seen[key] != e.slug:
                errors.append(f"alias {a!r} used by both {seen[key]} and {e.slug}")
            seen[key] = e.slug
    if errors:
        raise ValueError("Invalid exercise catalog:\n  " + "\n  ".join(errors))


def alias_map(exercises: list[Exercise]) -> dict[str, str]:
    """Normalized alias (including the canonical name) -> slug."""
    return {normalize_alias(a): e.slug for e in exercises for a in (e.name, *e.aliases)}
