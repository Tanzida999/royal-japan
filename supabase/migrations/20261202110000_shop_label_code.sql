-- Short shop code printed on product labels instead of the shop name (a phone can be sold in another shop,
-- so the customer should not see a different shop's name on the label). Owner can change it on the Shops page. Safe to run again.
alter table public.shops add column if not exists label_code text;
alter table public.shops drop constraint if exists shops_label_code_check;
alter table public.shops add constraint shops_label_code_check check (label_code is null or label_code ~ '^[A-Z0-9-]{1,6}$');
create unique index if not exists shops_label_code_key on public.shops (label_code) where label_code is not null;

update public.shops set label_code = v.code
from (values ('Royal Japan Shinjuku 1','S1'), ('Global Mobile & PC','S2'), ('Rj Mobile Ikebukuro','S3'), ('Akiba Mobile Store','S4'), ('Istore Jp','S5')) v(name, code)
where shops.name = v.name and shops.label_code is null
  and not exists (select 1 from public.shops o where o.label_code = v.code);

create or replace function public.set_shop_label_code(_shop_id uuid, _code text)
returns text language plpgsql security definer set search_path = public as $$
declare c text := nullif(upper(btrim(coalesce(_code, ''))), '');
begin
  if not has_role(auth.uid(), 'owner') then raise exception 'Only the owner can change this'; end if;
  if c is not null and c !~ '^[A-Z0-9-]{1,6}$' then raise exception 'Use 1–6 letters or numbers, e.g. S1'; end if;
  if c is not null and exists (select 1 from shops where label_code = c and id <> _shop_id) then raise exception 'Another shop already uses %', c; end if;
  update shops set label_code = c where id = _shop_id;
  if not found then raise exception 'Shop not found'; end if;
  perform log_app_event('shop_label_code', 'shops', _shop_id::text, jsonb_build_object('label_code', c, 'shop_id', _shop_id));
  return c;
end $$;
revoke all on function public.set_shop_label_code(uuid, text) from public, anon;
grant execute on function public.set_shop_label_code(uuid, text) to authenticated;
notify pgrst, 'reload schema';
