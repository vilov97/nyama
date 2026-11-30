-- A private drawer for rows taken out of the live tables during clean-up, so a
-- removal can be looked at or put back. Applied 2026-11-24 as migration
-- `archive_removed_records`. Safe to run again.
--
-- Not reachable from the app: the schema is not exposed by the API and no app
-- role has any right on it. Read it from the Supabase SQL editor.
create schema if not exists archive;
revoke all on schema archive from public, anon, authenticated;

create table if not exists archive.removed_records (
  id          bigint generated always as identity primary key,
  removed_at  timestamptz not null default now(),
  batch       text not null,   -- one name per clean-up, e.g. test-customers-2026-11-24
  source      text not null,   -- the table the row came from
  record_id   text,
  data        jsonb not null   -- the whole row as it was
);
alter table archive.removed_records enable row level security;
revoke all on archive.removed_records from public, anon, authenticated;
create index if not exists removed_records_batch_idx on archive.removed_records (batch);

-- What is in it:
--   select batch, source, count(*) from archive.removed_records group by 1, 2 order by 1, 2;
