-- Full-time / part-time for each staff member. Set by the owner on the Staff page; shown in the attendance report.
alter table public.profiles add column if not exists employment_type text not null default 'full_time';
alter table public.profiles drop constraint if exists profiles_employment_type_check;
alter table public.profiles add constraint profiles_employment_type_check check (employment_type in ('full_time', 'part_time'));

create or replace function public.set_employment_type(_staff_id uuid, _type text)
returns text language plpgsql security definer set search_path = public as $$
declare old text;
begin
  if not has_role(auth.uid(), 'owner') then raise exception 'Only the owner can change this'; end if;
  if _type not in ('full_time', 'part_time') then raise exception 'Choose full time or part time'; end if;
  select employment_type into old from profiles where id = _staff_id;
  if not found then raise exception 'Staff not found'; end if;
  update profiles set employment_type = _type where id = _staff_id;
  perform log_app_event('employment_type_changed', 'profiles', _staff_id::text, jsonb_build_object('old', old, 'new', _type));
  return _type;
end $$;
revoke all on function public.set_employment_type(uuid, text) from public, anon;
grant execute on function public.set_employment_type(uuid, text) to authenticated;

-- names list now also says full / part time
drop function if exists public.staff_names();
create function public.staff_names()
returns table (id uuid, name text, staff_code text, employment_type text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.staff_code, p.employment_type from profiles p where auth.uid() is not null order by p.name
$$;
revoke all on function public.staff_names() from public, anon;
grant execute on function public.staff_names() to authenticated;
notify pgrst, 'reload schema';
