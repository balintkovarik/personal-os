-- OAuth 2.1 for the MCP connector (claude.ai custom connector).
-- Codes, access tokens and refresh tokens are stored only as SHA-256 hashes: a database dump cannot be replayed.
-- A "grant" is one user's approval for one client; deleting it revokes every token that belongs to it.

create table oauth_clients (
    client_id     text primary key,
    -- Registered metadata (redirect URIs, name, auth method). Dynamic client registration is open, but
    -- redirect URIs are checked against an allowlist. The secret authenticates the app, not the user.
    info          jsonb not null,
    created_at    timestamptz not null default now()
);

-- An authorization request waiting for the user to sign in and approve it (10 minutes).
create table oauth_pending (
    id_hash       text primary key,
    client_id     text not null references oauth_clients(client_id) on delete cascade,
    params        jsonb not null,
    expires_at    timestamptz not null
);

create table oauth_codes (
    code_hash     text primary key,
    client_id     text not null references oauth_clients(client_id) on delete cascade,
    user_id       bigint not null references users(id) on delete cascade,
    params        jsonb not null,
    expires_at    timestamptz not null
);

create table oauth_grants (
    id            bigint generated always as identity primary key,
    client_id     text not null references oauth_clients(client_id) on delete cascade,
    user_id       bigint not null references users(id) on delete cascade,
    scopes        text not null,
    resource      text,
    created_at    timestamptz not null default now(),
    last_used_at  timestamptz
);

create table oauth_tokens (
    token_hash    text primary key,
    kind          text not null check (kind in ('access', 'refresh')),
    grant_id      bigint not null references oauth_grants(id) on delete cascade,
    expires_at    timestamptz not null
);
create index oauth_tokens_grant_idx on oauth_tokens (grant_id);
