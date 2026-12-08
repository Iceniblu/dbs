-- Datasheet library: every datasheet downloaded from the generator is kept once per unique version, so it
-- can be browsed (/library) and reused as the start of a new one. Shared with everyone who has DBS access.
-- "Unique" = what prints about the product (everything except Type, project reference and copyright line,
-- plus the two pictures): the browser sends a fingerprint of that. Downloading the same content again only
-- marks the entry as used again. Pictures live in the private storage bucket dbs-datasheets, named by
-- their own hash so the same picture is stored once.

create table if not exists public.dbs_datasheets (
  id                 bigint generated always as identity primary key,
  fingerprint        text not null unique,
  type               text not null default '',   -- latest Type it was downloaded with (D4)
  title              text not null default '',   -- RECESSED FIXED DOWNLIGHT
  brand              text not null default '',
  code               text not null default '',
  description        text not null default '',
  specs              text not null default '',   -- "IP65 · 40 degree · 90 · 3000K · 971 lm · 11.7W", for the list and search
  doc_ref            text not null default '',   -- latest project reference it was downloaded with
  sheet              jsonb not null,             -- the generator's fields, pictures replaced by storage paths
  product_path       text,
  drawing_path       text,
  created_by         uuid default auth.uid() references auth.users (id) on delete set null,
  created_by_name    text not null default '',
  created_at         timestamptz not null default now(),
  last_used_at       timestamptz not null default now(),
  last_used_by_name  text not null default '',
  uses               int not null default 1
);
create index if not exists dbs_datasheets_last_used_idx on public.dbs_datasheets (last_used_at desc);

alter table public.dbs_datasheets enable row level security;
drop policy if exists "datasheets read" on public.dbs_datasheets;
drop policy if exists "datasheets add" on public.dbs_datasheets;
drop policy if exists "datasheets use again" on public.dbs_datasheets;
drop policy if exists "datasheets delete" on public.dbs_datasheets;
create policy "datasheets read" on public.dbs_datasheets for select using ((select public.has_app_access('dbs')));
create policy "datasheets add" on public.dbs_datasheets for insert with check ((select public.has_app_access('dbs')));
create policy "datasheets use again" on public.dbs_datasheets for update using ((select public.has_app_access('dbs'))) with check ((select public.has_app_access('dbs')));
-- Only whoever saved it, or the admin, can delete an entry.
create policy "datasheets delete" on public.dbs_datasheets for delete
  using ((select public.has_app_access('dbs')) and (created_by = auth.uid() or (select public.is_admin())));

-- Save on download: a new entry for new content, otherwise mark the existing one as used again.
-- Returns the entry id and whether it was new.
create or replace function public.dbs_save_datasheet(p jsonb)
returns table (id bigint, created boolean)
language plpgsql security invoker set search_path = public as $$
begin
  if not public.has_app_access('dbs') then
    raise exception 'No access to DBS';
  end if;
  return query
  insert into public.dbs_datasheets as d
    (fingerprint, type, title, brand, code, description, specs, doc_ref, sheet, product_path, drawing_path, created_by_name, last_used_by_name)
  values (
    p ->> 'fingerprint', coalesce(p ->> 'type', ''), coalesce(p ->> 'title', ''), coalesce(p ->> 'brand', ''),
    coalesce(p ->> 'code', ''), coalesce(p ->> 'description', ''), coalesce(p ->> 'specs', ''), coalesce(p ->> 'doc_ref', ''), p -> 'sheet',
    nullif(p ->> 'product_path', ''), nullif(p ->> 'drawing_path', ''), coalesce(p ->> 'name', ''), coalesce(p ->> 'name', '')
  )
  on conflict (fingerprint) do update set
    type = excluded.type, doc_ref = excluded.doc_ref, sheet = excluded.sheet,
    last_used_at = now(), last_used_by_name = excluded.last_used_by_name, uses = d.uses + 1
  returning d.id, (xmax = 0);
end;
$$;
revoke all on function public.dbs_save_datasheet(jsonb) from public, anon;
grant execute on function public.dbs_save_datasheet(jsonb) to authenticated;

-- Pictures: private bucket, readable and writable by DBS users. Files are never overwritten or deleted
-- from the app (one picture can belong to several entries).
insert into storage.buckets (id, name, public)
values ('dbs-datasheets', 'dbs-datasheets', false)
on conflict (id) do nothing;

drop policy if exists "dbs datasheet pictures read" on storage.objects;
drop policy if exists "dbs datasheet pictures add" on storage.objects;
create policy "dbs datasheet pictures read" on storage.objects for select
  using (bucket_id = 'dbs-datasheets' and (select public.has_app_access('dbs')));
create policy "dbs datasheet pictures add" on storage.objects for insert
  with check (bucket_id = 'dbs-datasheets' and (select public.has_app_access('dbs')));
