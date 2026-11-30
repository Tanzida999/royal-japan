-- Double entries list: also return battery, condition and who added each entry, so the owner can compare
-- the two entries (with their photos) from the office. Safe to run again.
drop function if exists public.possible_double_entries(uuid);
create function public.possible_double_entries(_product_id uuid default null)
returns table (a_id uuid, a_code text, a_imei text, a_imei2 text, a_status text, a_added timestamptz, a_price integer,
               b_id uuid, b_code text, b_imei text, b_imei2 text, b_status text, b_added timestamptz, b_price integer,
               model text, storage text, color text, shop text, certain boolean,
               a_battery text, b_battery text, a_condition text, b_condition text, a_staff text, b_staff text)
language sql stable security definer set search_path = public as $$
  select a.id, a.product_code, a.imei, a.imei2, a.status, a.created_at, a.selling_price,
         b.id, b.product_code, b.imei, b.imei2, b.status, b.created_at, b.selling_price,
         m.brand || ' ' || m.model, a.storage, a.color, s.name,
         coalesce(a.imei2 = b.imei or b.imei2 = a.imei, false) as certain,
         coalesce(a.battery_health::text || '%', a.specs->>'battery', ''), coalesce(b.battery_health::text || '%', b.specs->>'battery', ''),
         a.condition, b.condition, a.staff_code, b.staff_code
  from products a
  join products b on b.id <> a.id and b.model_id = a.model_id and lower(b.storage) = lower(a.storage)
    and lower(b.color) = lower(a.color) and b.shop_id = a.shop_id
    and (left(b.imei, 8) = left(a.imei, 8) or a.imei2 = b.imei or b.imei2 = a.imei)
    and (a.created_at, a.id) < (b.created_at, b.id)
  join models m on m.id = a.model_id
  left join shops s on s.id = a.shop_id
  where auth.uid() is not null
    and (has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager') or works_at_shop(a.shop_id))
    and a.imei ~ '^[0-9]{15}$' and b.imei ~ '^[0-9]{15}$'
    and not (a.status = 'sold' and b.status = 'sold')
    and (_product_id is null or _product_id in (a.id, b.id))
    and not exists (select 1 from double_entry_ok ok where ok.a_id = least(a.id, b.id) and ok.b_id = greatest(a.id, b.id))
  order by s.name, m.brand, m.model, a.created_at
$$;
revoke all on function public.possible_double_entries(uuid) from public, anon;
grant execute on function public.possible_double_entries(uuid) to authenticated;
notify pgrst, 'reload schema';
