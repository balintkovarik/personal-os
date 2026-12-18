-- A set whose values were copied from an earlier workout and not confirmed yet (the web app shows it dimmed).
alter table sets add column prefilled boolean not null default false;
