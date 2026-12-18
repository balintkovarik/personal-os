"""Command line: `uv run pos <command>`."""

import argparse
import hashlib
import sys
from pathlib import Path

from . import reports
from .catalog import alias_map, load_catalog


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def cmd_migrate(args) -> None:
    from .db import connect, migrate, sync_catalog

    with connect() as conn:
        applied = migrate(conn)
        with conn.transaction():
            n = sync_catalog(conn)
    print(f"Migrations applied: {', '.join(applied) or 'none (up to date)'}")
    print(f"Exercise catalog synced: {n} exercises")


def cmd_import_repcount(args) -> None:
    from .importers import repcount

    path = Path(args.file)
    result = repcount.parse(path)
    sets = result.sets
    first, last = result.sessions[0].started_at, result.sessions[-1].started_at
    print(f"Read {result.rows_read} rows: {len(result.sessions)} workouts, {len(sets)} sets "
          f"({first:%Y-%m-%d} to {last:%Y-%m-%d}).")
    print(f"Skipped {len(result.skipped)} row(s):")
    for s in result.skipped:
        print(f"  line {s.line}: {s.workout} {s.exercise} - {s.reason}")
    flagged = [(sess, s) for sess in result.sessions for s in sess.sets if s.needs_review]
    print(f"Flagged for review {len(flagged)} set(s) (imported, excluded from PRs):")
    for sess, s in flagged:
        print(f"  {sess.source_key} #{s.position} {s.exercise_name}: "
              f"{s.weight_kg if s.weight_kg is not None else '-'} kg x {s.reps if s.reps is not None else '-'}"
              f" - {', '.join(s.review_reasons)}")
    print(f"RPE found on {sum(s.rpe is not None for s in sets)} set(s).")

    if args.dry_run:
        unmapped = repcount.unmapped_exercises(result, set(alias_map(load_catalog())))
        _print_unmapped(unmapped)
        print("Dry run: nothing written." if not unmapped else "Dry run: fix the names above first.")
        sys.exit(1 if unmapped else 0)

    from .db import connect, sync_catalog

    with connect() as conn:
        with conn.transaction():
            sync_catalog(conn)
        try:
            stats = repcount.load(conn, result, path.name, _sha256(path))
        except repcount.UnmappedExercises as e:
            _print_unmapped(e.names)
            sys.exit("Nothing was written.")
    missing = stats.pop("sessions_missing_from_file")
    print("Written:", ", ".join(f"{k}={v}" for k, v in stats.items()))
    if missing:
        print(f"{len(missing)} workout(s) in the database are not in this file (kept): {', '.join(missing[:10])}")


def cmd_export(args) -> None:
    from .db import connect
    from .export import write_export

    with connect() as conn:
        n = write_export(conn, args.out)
    print(f"Wrote {n['workouts']} workouts and {n['exercises']} exercises to {args.out}")
    print("This file contains your personal data: keep it out of git and import it in the app under Profile > Import data.")


def revoke_connections_for_user(conn, username: str) -> None:
    conn.execute("delete from oauth_grants where user_id = (select id from users where username = %s)", (username,))


def cmd_connections(args) -> None:
    from .api import oauth
    from .db import connect

    with connect() as conn:
        rows = oauth.list_grants(conn)
    if not rows:
        print("No Claude connections.")
    for gid, client, user, created, used, scopes in rows:
        access = "read+write" if oauth.WRITE_SCOPE in scopes.split() else "read-only"
        when = f"last used {used:%Y-%m-%d %H:%M} UTC" if used else "never used"
        print(f"{gid:>4}  {client:<24} user={user:<12} {access:<10} connected {created:%Y-%m-%d %H:%M} UTC  {when}")


def cmd_revoke(args) -> None:
    from .api import oauth
    from .db import connect

    if not args.all and args.id is None:
        sys.exit("Give a connection id (see `pos connections`) or --all.")
    with connect() as conn:
        n = oauth.revoke_grants(conn, None if args.all else args.id)
    print(f"Revoked {n} connection(s). Their tokens stop working immediately.")


def cmd_user(args) -> None:
    import getpass

    from .api.auth import hash_password
    from .db import connect

    if args.password_stdin:
        password = sys.stdin.readline().rstrip("\n")
    else:
        password = getpass.getpass(f"Password for {args.username}: ")
    if len(password) < 12:
        sys.exit("Use at least 12 characters.")
    if not args.password_stdin and getpass.getpass("Again: ") != password:
        sys.exit("The passwords do not match.")
    with connect() as conn, conn.transaction():
        conn.execute(
            """insert into users (username, password_hash) values (%s, %s)
               on conflict (username) do update set password_hash = excluded.password_hash""",
            (args.username, hash_password(password)),
        )
        # A new password signs out every device and ends every Claude connection.
        conn.execute("delete from auth_sessions where user_id = (select id from users where username = %s)", (args.username,))
        revoke_connections_for_user(conn, args.username)
    print(f"User {args.username} saved. Sign in with it in the web app.")


def cmd_serve(args) -> None:
    import uvicorn

    uvicorn.run("personal_os.api:app", host=args.host, port=args.port, proxy_headers=True, forwarded_allow_ips="*" if args.behind_proxy else "127.0.0.1")


def _print_unmapped(unmapped: dict[str, int]) -> None:
    if not unmapped:
        print("All exercise names map to the catalog.")
        return
    print(f"{len(unmapped)} exercise name(s) not in catalog/exercises.toml - add them as aliases:")
    for name, count in sorted(unmapped.items(), key=lambda kv: -kv[1]):
        print(f"  {name!r}: {count} set(s)")


def _report(fn, **kw):
    def run(args):
        from .db import connect

        with connect() as conn:
            print(fn(conn, **{k: getattr(args, k) for k in kw}))
    return run


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="pos", description="personal-os tools")
    sub = p.add_subparsers(required=True)

    sub.add_parser("migrate", help="apply database migrations and sync the exercise catalog").set_defaults(fn=cmd_migrate)

    imp = sub.add_parser("import", help="import data from a source").add_subparsers(required=True)
    rc = imp.add_parser("repcount", help="import a RepCount CSV export (safe to run again)")
    rc.add_argument("file")
    rc.add_argument("--dry-run", action="store_true", help="parse and check only; no database needed")
    rc.set_defaults(fn=cmd_import_repcount)

    ex = sub.add_parser("export", help="export training data as JSON for the web app")
    ex.add_argument("--out", required=True, help="output file, e.g. exports/training.json (git-ignored folder)")
    ex.set_defaults(fn=cmd_export)

    u = sub.add_parser("user", help="create a web app user, or set a new password (asks for it)")
    u.add_argument("username")
    u.add_argument("--password-stdin", action="store_true", help="read the password from standard input (for scripts)")
    u.set_defaults(fn=cmd_user)

    sub.add_parser("connections", help="list apps connected through the MCP server (e.g. Claude)").set_defaults(fn=cmd_connections)
    rv = sub.add_parser("revoke", help="revoke an MCP connection (all tokens of it stop working at once)")
    rv.add_argument("id", nargs="?", type=int, help="connection id from `pos connections`")
    rv.add_argument("--all", action="store_true", help="revoke every connection")
    rv.set_defaults(fn=cmd_revoke)

    sv = sub.add_parser("serve", help="run the API and the built web app")
    sv.add_argument("--host", default="127.0.0.1")
    sv.add_argument("--port", type=int, default=8000)
    sv.add_argument("--behind-proxy", action="store_true", help="trust X-Forwarded-* headers (only behind Caddy)")
    sv.set_defaults(fn=cmd_serve)

    sub.add_parser("prs", help="all-time heaviest set and best e1RM per exercise").set_defaults(fn=_report(reports.prs))
    sub.add_parser("review", help="list sets flagged for review").set_defaults(fn=_report(reports.review))
    s = sub.add_parser("sessions", help="show random workouts (or one date) set by set, for spot-checks")
    s.add_argument("-n", "--count", type=int, default=3)
    s.add_argument("--date", help="local date, YYYY-MM-DD")
    s.set_defaults(fn=_report(reports.sessions, count=None, date=None))

    args = p.parse_args(argv)
    args.fn(args)


if __name__ == "__main__":
    main()
