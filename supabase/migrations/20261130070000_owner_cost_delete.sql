-- Owner tools on a product: change the cost (purchase price) and delete a product added by mistake.
-- Both are written to the activity log; a deleted product's full details are kept in the log. Safe to run again.

create or replace function public.set_product_cost(_product_id uuid, _purchase_price integer)
returns integer language plpgsql security definer set search_path = public as $$
declare p products; old_price integer;
begin
  if not has_role(auth.uid(), 'owner') then raise exception 'Only the owner can change the cost'; end if;
  if _purchase_price is null or _purchase_price < 0 or _purchase_price > 10000000 then raise exception 'Enter a cost between ¥0 and ¥10,000,000'; end if;
  select * into p from products where id = _product_id;
  if not found then raise exception 'Product not found'; end if;
  select purchase_price into old_price from product_costs where product_id = p.id for update;
  if found then
    update product_costs set purchase_price = _purchase_price where product_id = p.id;
  else
    insert into product_costs (product_id, purchase_price, created_by) values (p.id, _purchase_price, auth.uid());
  end if;
  perform log_app_event('product_cost_changed', 'product_costs', p.product_code,
    jsonb_build_object('old', old_price, 'new', _purchase_price, 'shop_id', p.shop_id));
  return _purchase_price;
end $$;

create or replace function public.delete_product(_product_id uuid, _reason text)
returns text language plpgsql security definer set search_path = public as $$
declare r products;
begin
  if not has_role(auth.uid(), 'owner') then raise exception 'Only the owner can delete a product'; end if;
  if length(btrim(coalesce(_reason, ''))) < 3 then raise exception 'Write why you are deleting it'; end if;
  select * into r from products where id = _product_id for update;
  if not found then raise exception 'Product not found'; end if;
  if r.status = 'sold' or exists (select 1 from sales where product_id = r.id) then
    raise exception '% is sold. A sold product cannot be deleted (it is on a receipt).', r.product_code;
  end if;
  if exists (select 1 from transfers where product_id = r.id and status in ('requested', 'accepted')) then
    raise exception '% has an open transfer. Cancel the transfer first.', r.product_code;
  end if;
  if exists (select 1 from held_sale_phones where product_id = r.id) then
    raise exception '% is in a held (parked) sale. Remove it from that sale first.', r.product_code;
  end if;
  perform log_app_event('product_deleted', 'products', r.product_code, jsonb_build_object(
    'deleted', to_jsonb(r),
    'cost', (select to_jsonb(c) from product_costs c where c.product_id = r.id),
    'photos', (select coalesce(jsonb_agg(to_jsonb(ph)), '[]'::jsonb) from product_photos ph where ph.product_id = r.id),
    'reason', left(btrim(_reason), 300), 'shop_id', r.shop_id));
  delete from product_photos where product_id = r.id;
  delete from transfers where product_id = r.id;
  if to_regclass('public.double_entry_ok') is not null then
    execute 'delete from public.double_entry_ok where $1 in (a_id, b_id)' using r.id;
  end if;
  delete from product_costs where product_id = r.id;
  delete from products where id = r.id;
  return r.product_code;
exception when foreign_key_violation then
  raise exception '% is used in other records (order, invoice or request) and cannot be deleted.', r.product_code;
end $$;

revoke all on function public.set_product_cost(uuid, integer), public.delete_product(uuid, text) from public, anon;
grant execute on function public.set_product_cost(uuid, integer), public.delete_product(uuid, text) to authenticated;
notify pgrst, 'reload schema';
