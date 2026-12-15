-- The web app syncs with these tables.
-- Every synced row carries change_seq (from one global sequence, bumped on insert and update):
-- a client asks for "everything with change_seq > my cursor". Deletions are kept as tombstones
-- (deleted_at) so other devices learn about them. Ids the app sees are text: exercise slug,
-- session/block/set uid, category id, routine uid.

create sequence sync_seq;

create function bump_change_seq() returns trigger language plpgsql as $$
begin
    new.change_seq := nextval('sync_seq');
    return new;
end $$;

-- Categories --------------------------------------------------------------------
create table categories (
    id          text primary key,
    name        text not null,
    position    integer not null default 0,
    updated_at  timestamptz not null default now(),
    deleted_at  timestamptz,
    change_seq  bigint not null default nextval('sync_seq')
);
insert into categories (id, name, position) values
    ('abs', 'Abs', 0), ('back', 'Back', 1), ('biceps', 'Biceps', 2), ('cardio', 'Cardio', 3), ('chest', 'Chest', 4),
    ('full-body', 'Full body', 5), ('legs', 'Legs', 6), ('shoulders', 'Shoulders', 7), ('triceps', 'Triceps', 8), ('other', 'Other', 9);
insert into categories (id, name, position)
    select distinct category, initcap(replace(category, '-', ' ')), 100 from exercises
    where category not in (select id from categories);

-- Exercises -----------------------------------------------------------------------
alter table exercises
    add column exercise_type     text not null default 'weight_reps'
        check (exercise_type in ('weight_reps', 'bodyweight_reps', 'assisted_bodyweight', 'reps_only', 'duration', 'distance_duration')),
    add column unilateral        boolean not null default false,
    -- Share of bodyweight counted in volume for bodyweight types (null = 100 %).
    add column bodyweight_factor numeric(4,3) check (bodyweight_factor between 0 and 1),
    add column notes             text,
    add column updated_at        timestamptz not null default now(),
    add column deleted_at        timestamptz,
    add column change_seq        bigint not null default nextval('sync_seq');
update exercises set exercise_type = 'bodyweight_reps' where is_bodyweight;

-- Sessions (workouts) -------------------------------------------------------------
alter table sessions
    add column uid           text unique,
    add column bodyweight_kg numeric(5,2) check (bodyweight_kg > 0),
    add column routine_uid   text,
    -- Set when a workout that came from an importer is changed in the app: the importer then leaves it alone.
    add column edited_in_app boolean not null default false,
    add column deleted_at    timestamptz,
    add column change_seq    bigint not null default nextval('sync_seq');
update sessions set uid = 'db-' || id;

create function default_session_uid() returns trigger language plpgsql as $$
begin
    if new.uid is null then new.uid := 'db-' || new.id; end if;
    return new;
end $$;
create trigger sessions_uid before insert on sessions for each row execute function default_session_uid();
alter table sessions alter column uid set not null;

-- Blocks: one exercise inside a workout, in order; sets belong to a block. ----------
create table blocks (
    id           bigint generated always as identity primary key,
    session_id   bigint not null references sessions(id) on delete cascade,
    uid          text not null,
    position     integer not null,
    exercise_id  bigint not null references exercises(id),
    note         text,
    -- Neighbouring blocks with the same superset_uid are done as a superset.
    superset_uid text,
    unique (session_id, position)
);
create index blocks_exercise_idx on blocks (exercise_id);

alter table sets
    add column uid        text,
    add column block_id   bigint references blocks(id) on delete cascade,
    add column set_type   text not null default 'normal' check (set_type in ('normal', 'warmup', 'drop', 'failure')),
    add column duration_s integer check (duration_s >= 0),
    add column distance_m numeric(9,1) check (distance_m >= 0);
update sets set uid = 'db-set-' || id;

create function default_set_uid() returns trigger language plpgsql as $$
begin
    if new.uid is null then new.uid := 'db-set-' || new.id; end if;
    return new;
end $$;
create trigger sets_uid before insert on sets for each row execute function default_set_uid();
alter table sets alter column uid set not null;

-- Existing sets: consecutive sets of the same exercise form one block (as in the source app).
with ordered as (
    select id, session_id, exercise_id, position,
           case when lag(exercise_id) over (partition by session_id order by position) = exercise_id then 0 else 1 end as starts
    from sets
), grouped as (
    select *, sum(starts) over (partition by session_id order by position) - 1 as block_pos from ordered
), new_blocks as (
    insert into blocks (session_id, uid, position, exercise_id)
    select distinct session_id, 'db-' || session_id || '-' || block_pos, block_pos, exercise_id from grouped where starts = 1
    returning id, session_id, position
)
update sets s set block_id = b.id
from grouped g join new_blocks b on b.session_id = g.session_id and b.position = g.block_pos
where s.id = g.id;
alter table sets alter column block_id set not null;

-- Routines and settings are plans and preferences, not measurements: stored as documents. --
create table routines (
    uid         text primary key,
    name        text not null,
    position    integer not null default 0,
    doc         jsonb not null,
    updated_at  timestamptz not null default now(),
    deleted_at  timestamptz,
    change_seq  bigint not null default nextval('sync_seq')
);

create table app_settings (
    id          text primary key,
    doc         jsonb not null,
    updated_at  timestamptz not null default now(),
    deleted_at  timestamptz,
    change_seq  bigint not null default nextval('sync_seq')
);

create trigger categories_seq before update on categories for each row execute function bump_change_seq();
create trigger exercises_seq before update on exercises for each row execute function bump_change_seq();
create trigger sessions_seq before update on sessions for each row execute function bump_change_seq();
create trigger routines_seq before update on routines for each row execute function bump_change_seq();
create trigger app_settings_seq before update on app_settings for each row execute function bump_change_seq();

create index categories_seq_idx on categories (change_seq);
create index exercises_seq_idx on exercises (change_seq);
create index sessions_seq_idx on sessions (change_seq);
create index routines_seq_idx on routines (change_seq);

-- Sign-in -------------------------------------------------------------------------
create table users (
    id            bigint generated always as identity primary key,
    username      text not null unique,
    password_hash text not null,
    created_at    timestamptz not null default now()
);

create table auth_sessions (
    -- SHA-256 of the cookie token; the token itself is never stored.
    token_hash  text primary key,
    user_id     bigint not null references users(id) on delete cascade,
    created_at  timestamptz not null default now(),
    expires_at  timestamptz not null,
    user_agent  text
);
