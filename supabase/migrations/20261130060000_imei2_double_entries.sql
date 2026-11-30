-- Dual-SIM phones have two IMEIs. Until now only one was stored, so the same phone could be added twice
-- (once with IMEI 1, once with IMEI 2). This update:
--   1) stores IMEI 2 and blocks any number that is already used as IMEI 1 or IMEI 2 of another product;
--   2) lists possible double entries (same shop, model, storage, colour and IMEI type code) for checking;
--   3) lets the owner or a manager remove a double entry that has not been sold (a copy is kept in the activity log).
-- Safe to run again.

create or replace function public.log_app_event(_action text, _table text, _record_id text, _details jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare pr public.profiles;
begin
  select * into pr from profiles where id = auth.uid();
  insert into audit_log (user_id, user_name, staff_code, shop_id, action, table_name, record_id, new_values, device)
  values (auth.uid(), pr.name, pr.staff_code, coalesce(nullif(_details->>'shop_id','')::uuid, pr.shop_id), left(_action,50), left(_table,50), left(_record_id,100), _details, request_device());
end $$;
revoke all on function public.log_app_event(text, text, text, jsonb) from public, anon, authenticated;

alter table public.products add column if not exists imei2 text;
alter table public.products drop constraint if exists products_imei2_check;
alter table public.products add constraint products_imei2_check check (imei2 is null or (imei2 ~ '^[0-9]{15}$' and imei2 <> imei));
create unique index if not exists products_imei2_key on public.products (imei2) where imei2 is not null;

-- one number can belong to only one product, whether it was saved as IMEI 1 or IMEI 2
create or replace function public.guard_imei_pair() returns trigger
language plpgsql security definer set search_path = public as $$
declare other text;
begin
  select product_code into other from products
  where id <> new.id and (imei2 = new.imei or (new.imei2 is not null and (imei = new.imei2 or imei2 = new.imei2)))
  limit 1;
  if other is not null then
    raise exception 'This phone is already in the system as % (same IMEI 1/IMEI 2). Do not add it twice.', other;
  end if;
  return new;
end $$;
drop trigger if exists guard_imei_pair on public.products;
create trigger guard_imei_pair before insert or update of imei, imei2 on public.products
  for each row execute function public.guard_imei_pair();

create or replace function public.set_product_imei2(_product_id uuid, _imei2 text)
returns text language plpgsql security definer set search_path = public as $$
declare v text := nullif(regexp_replace(coalesce(_imei2, ''), '[^0-9]', '', 'g'), ''); p products;
begin
  select * into p from products where id = _product_id;
  if not found then raise exception 'Product not found'; end if;
  if not (can_edit_product(_product_id) or has_role(auth.uid(), 'manager')) then raise exception 'Not allowed'; end if;
  if v is not null and v !~ '^[0-9]{15}$' then raise exception 'IMEI 2 must have 15 digits'; end if;
  if v = p.imei then raise exception 'IMEI 2 is the same as IMEI 1'; end if;
  if v is not null and exists (select 1 from products where id <> p.id and imei = v) then
    raise exception 'IMEI 2 % is already saved as product % — this phone was added twice. Ask the owner or a manager to remove the extra entry.', v, (select product_code from products where id <> p.id and imei = v limit 1);
  end if;
  update products set imei2 = v where id = p.id;
  perform log_app_event('product_imei2', 'products', p.product_code, jsonb_build_object('imei2', v, 'shop_id', p.shop_id));
  return v;
end $$;

-- pairs someone checked and confirmed are two different phones
create table if not exists public.double_entry_ok (
  a_id uuid not null references public.products(id) on delete cascade,
  b_id uuid not null references public.products(id) on delete cascade,
  checked_by uuid references auth.users(id),
  checked_at timestamptz not null default now(),
  primary key (a_id, b_id)
);
alter table public.double_entry_ok enable row level security;

-- Possible double entries: same shop, model, storage, colour and the same first 8 IMEI digits (model code),
-- at least one not sold. These can also be two different phones of the same model: check each phone with *#06#.
create or replace function public.possible_double_entries(_product_id uuid default null)
returns table (a_id uuid, a_code text, a_imei text, a_imei2 text, a_status text, a_added timestamptz, a_price integer,
               b_id uuid, b_code text, b_imei text, b_imei2 text, b_status text, b_added timestamptz, b_price integer,
               model text, storage text, color text, shop text, certain boolean)
language sql stable security definer set search_path = public as $$
  select a.id, a.product_code, a.imei, a.imei2, a.status, a.created_at, a.selling_price,
         b.id, b.product_code, b.imei, b.imei2, b.status, b.created_at, b.selling_price,
         m.brand || ' ' || m.model, a.storage, a.color, s.name,
         coalesce(a.imei2 = b.imei or b.imei2 = a.imei, false) as certain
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

create or replace function public.mark_not_double(_a uuid, _b uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from products p where p.id in (_a, _b) and works_at_shop(p.shop_id)) then raise exception 'Not allowed'; end if;
  insert into double_entry_ok (a_id, b_id, checked_by) values (least(_a, _b), greatest(_a, _b), auth.uid()) on conflict do nothing;
  perform log_app_event('double_entry_checked', 'products', (select string_agg(product_code, ' / ') from products where id in (_a, _b)), jsonb_build_object('a', _a, 'b', _b));
end $$;

-- owner/manager: remove the extra entry of a phone that was added twice. Keeps the other entry and stores
-- the removed one's other IMEI on it as IMEI 2. Sold phones and phones in a sale or transfer cannot be removed.
create or replace function public.remove_double_entry(_remove uuid, _keep uuid, _reason text)
returns text language plpgsql security definer set search_path = public as $$
declare r products; k products; photos jsonb;
begin
  if not (has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager')) then
    raise exception 'Only the owner or a manager can remove a double entry';
  end if;
  if _remove = _keep then raise exception 'Pick two different entries'; end if;
  select * into r from products where id = _remove for update;
  select * into k from products where id = _keep for update;
  if r.id is null or k.id is null then raise exception 'Product not found'; end if;
  if r.model_id <> k.model_id then raise exception 'These are different models — not a double entry'; end if;
  if r.status = 'sold' or exists (select 1 from sales where product_id = r.id) then
    raise exception '% is sold. Remove the other entry (the one still in stock) instead.', r.product_code;
  end if;
  if exists (select 1 from transfers where product_id = r.id and status in ('requested', 'accepted')) then
    raise exception '% has an open transfer. Cancel the transfer first.', r.product_code;
  end if;
  if exists (select 1 from held_sale_phones where product_id = r.id) then
    raise exception '% is in a held (parked) sale. Remove it from that sale first.', r.product_code;
  end if;
  if length(btrim(coalesce(_reason, ''))) < 3 then raise exception 'Write why (e.g. same phone, IMEI 2)'; end if;

  select coalesce(jsonb_agg(to_jsonb(ph)), '[]'::jsonb) into photos from product_photos ph where ph.product_id = r.id;
  perform log_app_event('double_entry_removed', 'products', r.product_code, jsonb_build_object(
    'removed', to_jsonb(r), 'cost', (select to_jsonb(c) from product_costs c where c.product_id = r.id),
    'photos', photos, 'kept', k.product_code, 'reason', left(btrim(_reason), 300), 'shop_id', r.shop_id));

  -- move photos to the kept entry if it has none
  if not exists (select 1 from product_photos where product_id = k.id) then
    update product_photos set product_id = k.id where product_id = r.id;
  end if;
  delete from product_photos where product_id = r.id;
  delete from transfers where product_id = r.id;
  delete from double_entry_ok where r.id in (a_id, b_id);
  delete from product_costs where product_id = r.id;
  delete from products where id = r.id;
  -- remember the removed number as IMEI 2 of the kept phone so it can never be added again
  if k.imei2 is null and r.imei ~ '^[0-9]{15}$' and r.imei <> k.imei then
    update products set imei2 = r.imei where id = k.id;
  end if;
  return k.product_code;
exception when foreign_key_violation then
  raise exception '% is used in other records (sale, order or invoice) and cannot be removed. Tell the developer the product code.', r.product_code;
end $$;

revoke all on function public.set_product_imei2(uuid, text), public.possible_double_entries(uuid), public.mark_not_double(uuid, uuid),
  public.remove_double_entry(uuid, uuid, text) from public, anon;
grant execute on function public.set_product_imei2(uuid, text), public.possible_double_entries(uuid), public.mark_not_double(uuid, uuid),
  public.remove_double_entry(uuid, uuid, text) to authenticated;

notify pgrst, 'reload schema';
