-- Names of everyone who can add stock, so every shop can see who added a phone (a phone may have moved
-- from another shop). Only id, name and staff code; no email, phone or role. Safe to run again.
create or replace function public.staff_names()
returns table (id uuid, name text, staff_code text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.staff_code from profiles p where auth.uid() is not null order by p.name
$$;
revoke all on function public.staff_names() from public, anon;
grant execute on function public.staff_names() to authenticated;
notify pgrst, 'reload schema';
