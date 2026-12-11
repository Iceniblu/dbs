-- Datasheet library: where an entry came from ("Downloaded from the generator", or
-- "Imported from 26147-SPE-E-05 [01] Electrical Schedules" for entries read from a completed schedule).
-- Set when the entry is first saved; a later save of the same content keeps it.

alter table public.dbs_datasheets add column if not exists source text not null default '';

create or replace function public.dbs_save_datasheet(p jsonb)
returns table (id bigint, created boolean)
language plpgsql security invoker set search_path = public as $$
begin
  if not public.has_app_access('dbs') then
    raise exception 'No access to DBS';
  end if;
  return query
  insert into public.dbs_datasheets as d
    (fingerprint, type, title, brand, code, description, specs, doc_ref, sheet, product_path, drawing_path, source, created_by_name, last_used_by_name)
  values (
    p ->> 'fingerprint', coalesce(p ->> 'type', ''), coalesce(p ->> 'title', ''), coalesce(p ->> 'brand', ''),
    coalesce(p ->> 'code', ''), coalesce(p ->> 'description', ''), coalesce(p ->> 'specs', ''), coalesce(p ->> 'doc_ref', ''), p -> 'sheet',
    nullif(p ->> 'product_path', ''), nullif(p ->> 'drawing_path', ''), coalesce(p ->> 'source', ''),
    coalesce(p ->> 'name', ''), coalesce(p ->> 'name', '')
  )
  on conflict (fingerprint) do update set
    type = excluded.type, doc_ref = excluded.doc_ref, sheet = excluded.sheet,
    last_used_at = now(), last_used_by_name = excluded.last_used_by_name, uses = d.uses + 1
  returning d.id, (xmax = 0);
end;
$$;
revoke all on function public.dbs_save_datasheet(jsonb) from public, anon;
grant execute on function public.dbs_save_datasheet(jsonb) to authenticated;
