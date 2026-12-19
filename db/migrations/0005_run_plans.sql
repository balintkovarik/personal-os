-- Running: run plans (planned sessions with steps) and run results, both synced like workouts and routines.
--
-- run_plans: a plan is a document (name, kind, steps...) like routines; planned_date is also a column so
--   plans can be found by day. Dates are local calendar dates chosen by the user (no time zone).
-- runs: the table from 0001 (started_at, duration_s, distance_m, avg_hr, notes, source, source_key) is reused and
--   extended rather than replaced: it never held rows in the app, and it already follows the conventions
--   (metres, seconds, UTC). duration_s keeps meaning "moving time". Added: the app id (uid), the plan link, elapsed
--   time, max heart rate, elevation gain, laps, and the id of the file the run came from (external_id), plus the
--   sync columns every synced table has.
-- PRIVACY: no coordinates and no route are stored, only the summary, laps and heart-rate figures.

create table run_plans (
    uid          text primary key,
    name         text not null,
    kind         text not null check (kind in ('easy', 'long', 'recovery', 'intervals', 'threshold', 'sprints')),
    planned_date date,
    doc          jsonb not null,
    updated_at   timestamptz not null default now(),
    deleted_at   timestamptz,
    change_seq   bigint not null default nextval('sync_seq')
);
create index run_plans_date_idx on run_plans (planned_date);
create index run_plans_seq_idx on run_plans (change_seq);
create trigger run_plans_seq before update on run_plans for each row execute function bump_change_seq();

alter table runs
    add column uid              text unique,
    add column name             text,
    add column elapsed_s        integer check (elapsed_s >= 0),
    add column max_hr           smallint,
    add column elevation_gain_m numeric(7,1) check (elevation_gain_m >= 0),
    -- [{distanceM, timeS, avgHr?}], per lap or per kilometre. No positions.
    add column laps             jsonb,
    add column plan_uid         text,
    -- Hash of the imported file (or the watch's own id): importing it twice never makes a second run.
    add column external_id      text,
    add column updated_at       timestamptz not null default now(),
    add column deleted_at       timestamptz,
    add column change_seq       bigint not null default nextval('sync_seq');

create function default_run_uid() returns trigger language plpgsql as $$
begin
    if new.uid is null then new.uid := 'db-run-' || new.id; end if;
    return new;
end $$;
create trigger runs_uid before insert on runs for each row execute function default_run_uid();
update runs set uid = 'db-run-' || id;
alter table runs alter column uid set not null;

create trigger runs_seq before update on runs for each row execute function bump_change_seq();
create index runs_seq_idx on runs (change_seq);
create index runs_plan_idx on runs (plan_uid);
create unique index runs_external_id_idx on runs (external_id) where external_id is not null and deleted_at is null;
