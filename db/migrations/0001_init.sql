-- Core schema: training (sessions, exercises, sets), runs, meals and body metrics.
-- Conventions: weights in kg, distances in metres, durations in seconds, all timestamps UTC (timestamptz).
-- Every imported row records its source and a stable source_key, so importers can run again without duplicates.

create table import_runs (
    id            bigint generated always as identity primary key,
    source        text not null,
    file_name     text,
    file_sha256   text,
    started_at    timestamptz not null default now(),
    finished_at   timestamptz,
    stats         jsonb not null default '{}'
);

create table exercises (
    id            bigint generated always as identity primary key,
    slug          text not null unique,
    name          text not null,
    category      text not null,
    -- Bodyweight exercises store only the added load in weight_kg (0 = bodyweight alone).
    is_bodyweight boolean not null default false,
    -- A variant (e.g. pause squat) keeps its own PRs but can be grouped with its base lift.
    variant_of    bigint references exercises(id),
    created_at    timestamptz not null default now()
);

create table exercise_aliases (
    -- Lower-cased, whitespace-collapsed spelling as it appears in a source.
    alias         text primary key,
    exercise_id   bigint not null references exercises(id) on delete cascade
);

create table sessions (
    id            bigint generated always as identity primary key,
    started_at    timestamptz not null,
    ended_at      timestamptz,
    name          text,
    notes         text,
    source        text not null default 'manual',
    source_key    text,
    -- Hash of the source rows; an importer replaces a session's sets only when this changes.
    source_hash   text,
    import_run_id bigint references import_runs(id),
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now(),
    unique (source, source_key),
    check (ended_at is null or ended_at >= started_at)
);
create index sessions_started_at_idx on sessions (started_at);

create table sets (
    id            bigint generated always as identity primary key,
    session_id    bigint not null references sessions(id) on delete cascade,
    exercise_id   bigint not null references exercises(id),
    position      integer not null,
    weight_kg     numeric(6,2) check (weight_kg >= 0),
    reps          integer check (reps >= 0),
    rpe           numeric(3,1) check (rpe between 1 and 10),
    notes         text,
    -- Suspicious rows are kept but excluded from PRs until someone reviews them.
    needs_review  boolean not null default false,
    review_reason text,
    source        text not null default 'manual',
    created_at    timestamptz not null default now(),
    unique (session_id, position)
);
create index sets_exercise_idx on sets (exercise_id);

create table runs (
    id            bigint generated always as identity primary key,
    started_at    timestamptz not null,
    duration_s    integer check (duration_s >= 0),
    distance_m    numeric(9,1) check (distance_m >= 0),
    avg_hr        smallint,
    notes         text,
    source        text not null default 'manual',
    source_key    text,
    import_run_id bigint references import_runs(id),
    created_at    timestamptz not null default now(),
    unique (source, source_key)
);
create index runs_started_at_idx on runs (started_at);

create table meals (
    id            bigint generated always as identity primary key,
    eaten_at      timestamptz not null,
    description   text,
    kcal          numeric(7,1),
    protein_g     numeric(6,1),
    carbs_g       numeric(6,1),
    fat_g         numeric(6,1),
    source        text not null default 'manual',
    source_key    text,
    import_run_id bigint references import_runs(id),
    created_at    timestamptz not null default now(),
    unique (source, source_key)
);
create index meals_eaten_at_idx on meals (eaten_at);

create table body_metrics (
    id            bigint generated always as identity primary key,
    measured_at   timestamptz not null,
    -- Unit is part of the name, e.g. bodyweight_kg, body_fat_pct, sleep_min, resting_hr_bpm.
    metric        text not null check (metric ~ '^[a-z0-9_]+$'),
    value         numeric not null,
    source        text not null default 'manual',
    source_key    text,
    import_run_id bigint references import_runs(id),
    created_at    timestamptz not null default now(),
    unique (source, source_key)
);
create index body_metrics_metric_time_idx on body_metrics (metric, measured_at);
