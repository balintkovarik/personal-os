"""Database connection, migrations and catalog sync."""

import psycopg

from .catalog import Exercise, load_catalog, normalize_alias
from .config import MIGRATIONS_DIR, database_url


def connect(url: str | None = None) -> psycopg.Connection:
    return psycopg.connect(url or database_url())


def migrate(conn: psycopg.Connection) -> list[str]:
    """Apply db/migrations/*.sql in name order, each once, each in its own transaction."""
    with conn.transaction():
        conn.execute(
            "create table if not exists schema_migrations ("
            " version text primary key, applied_at timestamptz not null default now())"
        )
    applied = {r[0] for r in conn.execute("select version from schema_migrations")}
    done = []
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if path.stem in applied:
            continue
        with conn.transaction():
            conn.execute(path.read_text(encoding="utf-8"))
            conn.execute("insert into schema_migrations (version) values (%s)", (path.stem,))
        done.append(path.stem)
    return done


def _has_column(conn: psycopg.Connection, table: str, column: str) -> bool:
    return conn.execute(
        "select 1 from information_schema.columns where table_name = %s and column_name = %s", (table, column)
    ).fetchone() is not None


def sync_catalog(conn: psycopg.Connection, exercises: list[Exercise] | None = None) -> int:
    """Add catalog exercises and aliases that are missing. Never deletes anything.

    Once the web app syncs (migration 0002), the database is the source of truth: an exercise
    renamed, recategorised or deleted in the app is not reset by the catalog. Before that,
    the catalog still updates existing rows.
    """
    exercises = exercises if exercises is not None else load_catalog()
    app_owned = _has_column(conn, "exercises", "exercise_type")
    for e in exercises:
        if app_owned:
            conn.execute(
                "insert into categories (id, name, position) values (%s, %s, 100) on conflict (id) do nothing",
                (e.category, e.category.replace("-", " ").title()),
            )
            conn.execute(
                """insert into exercises (slug, name, category, is_bodyweight, exercise_type)
                   values (%s, %s, %s, %s, %s) on conflict (slug) do nothing""",
                (e.slug, e.name, e.category, e.bodyweight, "bodyweight_reps" if e.bodyweight else "weight_reps"),
            )
        else:
            conn.execute(
                """insert into exercises (slug, name, category, is_bodyweight)
                   values (%s, %s, %s, %s)
                   on conflict (slug) do update
                   set name = excluded.name, category = excluded.category,
                       is_bodyweight = excluded.is_bodyweight""",
                (e.slug, e.name, e.category, e.bodyweight),
            )
    ids = dict(conn.execute("select slug, id from exercises").fetchall())
    for e in exercises:
        parent = ids[e.variant_of] if e.variant_of else None
        conn.execute(
            "update exercises set variant_of = %s where slug = %s and variant_of is distinct from %s"
            + (" and variant_of is null" if app_owned else ""),
            (parent, e.slug, parent),
        )
        for a in (e.name, *e.aliases):
            conn.execute(
                """insert into exercise_aliases (alias, exercise_id) values (%s, %s)
                   on conflict (alias) do update set exercise_id = excluded.exercise_id""",
                (normalize_alias(a), ids[e.slug]),
            )
    return len(exercises)


def alias_ids(conn: psycopg.Connection) -> dict[str, int]:
    return dict(conn.execute("select alias, exercise_id from exercise_aliases").fetchall())
