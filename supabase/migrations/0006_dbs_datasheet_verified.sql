-- Datasheet library: "Verified" (someone has reviewed the entry and every part of it is valid).
-- Saving the same content again keeps the flag (same fingerprint, same entry); any change makes a new,
-- unverified entry. Any DBS user can set or clear it; who and when is recorded.

alter table public.dbs_datasheets add column if not exists verified boolean not null default false;
alter table public.dbs_datasheets add column if not exists verified_by_name text not null default '';
alter table public.dbs_datasheets add column if not exists verified_at timestamptz;

create or replace function public.dbs_set_verified(p_id bigint, p_verified boolean, p_name text)
returns table (id bigint, verified boolean, verified_by_name text, verified_at timestamptz)
language plpgsql security invoker set search_path = public as $$
begin
  if not public.has_app_access('dbs') then
    raise exception 'No access to DBS';
  end if;
  return query
  update public.dbs_datasheets as d set
    verified = p_verified,
    verified_by_name = case when p_verified then coalesce(p_name, '') else '' end,
    verified_at = case when p_verified then now() else null end
  where d.id = p_id
  returning d.id, d.verified, d.verified_by_name, d.verified_at;
end;
$$;
revoke all on function public.dbs_set_verified(bigint, boolean, text) from public, anon;
grant execute on function public.dbs_set_verified(bigint, boolean, text) to authenticated;
