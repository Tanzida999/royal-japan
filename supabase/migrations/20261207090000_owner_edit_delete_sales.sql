-- Owner only: edit or delete a sale in Sales History.
-- * owner_edit_sale: customer, staff, and the price of each item; totals, tax, payment amount (single payment / COD) follow.
-- * owner_delete_sale_item: take one item off a receipt (phone goes back to stock, accessory back to its count).
-- * owner_delete_sale: delete the whole receipt (all phones back in stock, accessories back, shipment removed).
-- Every change keeps a full copy of the old rows in the activity log (audit triggers do not record deletes).
-- Sales that have a return/exchange cannot be edited or deleted (the return keeps its own record).
-- Safe to run again.

create or replace function public._owner_only()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not has_role(auth.uid(), 'owner') then raise exception 'Only the owner can edit or delete sales'; end if;
end $$;

-- recompute a receipt after its lines changed: total, subtotal, tax, single payment amount, COD amount, item snapshot prices
create or replace function public._recalc_receipt(_receipt_id uuid)
returns receipts language plpgsql security definer set search_path = public as $$
declare r receipts; t bigint; parts jsonb; n int; diff bigint; last_amt bigint;
begin
  select * into r from receipts where id = _receipt_id for update;
  select coalesce((select sum(sale_price) from sales where receipt_id = r.id), 0) + coalesce((select sum(sale_price) from pos_sale_lines where receipt_id = r.id), 0) into t;
  parts := coalesce(r.payment_breakdown, '[]'::jsonb);
  n := jsonb_array_length(parts);
  if n <= 1 then
    parts := jsonb_build_array(jsonb_build_object('method', coalesce(parts->0->>'method', r.payment, 'Cash'), 'amount', t));
  elsif t <> r.total then
    -- split payment: the last payment takes the difference
    diff := t - r.total;
    last_amt := greatest((parts->(n - 1)->>'amount')::bigint + diff, 0);
    parts := jsonb_set(parts, array[(n - 1)::text, 'amount'], to_jsonb(last_amt));
  end if;
  update receipts set total = t, subtotal = t + coalesce(discount, 0), tax = floor(t * 10.0 / 110),
    payment_breakdown = parts, paid = case when n <= 1 then t else greatest(paid + (t - total), t) end, change_due = case when n <= 1 then 0 else change_due end,
    items = (select coalesce(jsonb_agg(
              case when it ? 'product_id' and exists (select 1 from sales s where s.receipt_id = r.id and s.product_id::text = it->>'product_id')
                   then it || jsonb_build_object('price', (select s.sale_price from sales s where s.receipt_id = r.id and s.product_id::text = it->>'product_id' limit 1),
                                                 'unit_price', (select s.sale_price from sales s where s.receipt_id = r.id and s.product_id::text = it->>'product_id' limit 1), 'discount', 0)
                   when it ? 'product_id' and coalesce(it->>'product_id', '') <> '' then null  -- phone taken off the receipt
                   else it end) filter (where not (it ? 'product_id' and coalesce(it->>'product_id','') <> '' and not exists (select 1 from sales s where s.receipt_id = r.id and s.product_id::text = it->>'product_id'))), '[]'::jsonb)
             from jsonb_array_elements(coalesce(r.items, '[]'::jsonb)) it)
  where id = r.id returning * into r;
  update shipments set cod_amount = r.total where receipt_id = r.id and cod;
  return r;
end $$;

create or replace function public.owner_edit_sale(_receipt_id uuid, _customer_name text, _customer_phone text, _staff_code text, _prices jsonb, _reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare r receipts; old jsonb; st profiles; it jsonb; p bigint; code text := nullif(upper(btrim(coalesce(_staff_code, ''))), '');
begin
  perform _owner_only();
  select * into r from receipts where id = _receipt_id for update;
  if not found then raise exception 'Sale not found'; end if;
  if exists (select 1 from product_returns pr join sales s on s.id = pr.sale_id where s.receipt_id = r.id) then
    raise exception 'This sale has a return / exchange. Edit is not possible — the return keeps its own record';
  end if;
  old := jsonb_build_object('receipt', to_jsonb(r), 'sales', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from sales s where s.receipt_id = r.id),
    'lines', (select coalesce(jsonb_agg(to_jsonb(l)), '[]') from pos_sale_lines l where l.receipt_id = r.id));
  if code is not null and code is distinct from upper(coalesce(r.staff_code, '')) then
    select * into st from profiles where upper(staff_code) = code;
    if not found then raise exception 'Staff code % was not found', code; end if;
    update receipts set staff_code = st.staff_code, staff_name = st.name where id = r.id;
    update sales set staff_code = st.staff_code where receipt_id = r.id;
  end if;
  update receipts set customer_name = left(btrim(coalesce(_customer_name, '')), 100), customer_phone = left(btrim(coalesce(_customer_phone, '')), 50) where id = r.id;
  update sales set customer_name = left(btrim(coalesce(_customer_name, '')), 100) where receipt_id = r.id;
  for it in select value from jsonb_array_elements(coalesce(_prices, '[]'::jsonb)) loop
    p := (it->>'price')::bigint;
    if p is null or p < 0 or p > 100000000 then raise exception 'Price must be 0 or more'; end if;
    if it->>'type' = 'phone' then
      update sales set sale_price = p where id = (it->>'id')::uuid and receipt_id = r.id;
    else
      update pos_sale_lines set sale_price = p where id = (it->>'id')::uuid and receipt_id = r.id;
    end if;
  end loop;
  r := _recalc_receipt(r.id);
  perform log_app_event('sale_edited_by_owner', 'receipts', r.id::text, jsonb_build_object('receipt_no', r.receipt_no, 'reason', left(coalesce(_reason, ''), 200), 'old', old, 'new_total', r.total));
  return jsonb_build_object('receipt_no', r.receipt_no, 'total', r.total);
end $$;

create or replace function public.owner_delete_sale_item(_receipt_id uuid, _item_id uuid, _type text, _reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare r receipts; s sales; l pos_sale_lines; left_items int;
begin
  perform _owner_only();
  select * into r from receipts where id = _receipt_id for update;
  if not found then raise exception 'Sale not found'; end if;
  if _type = 'phone' then
    select * into s from sales where id = _item_id and receipt_id = r.id for update;
    if not found then raise exception 'Item not found on this receipt'; end if;
    if exists (select 1 from product_returns where sale_id = s.id) then raise exception 'This phone was returned / exchanged — it keeps its return record'; end if;
    perform log_app_event('sale_item_deleted_by_owner', 'receipts', r.id::text, jsonb_build_object('receipt_no', r.receipt_no, 'reason', left(coalesce(_reason, ''), 200), 'sale', to_jsonb(s)));
    delete from sales where id = s.id;
    update products set status = 'in_stock' where id = s.product_id and status = 'sold';
  else
    select * into l from pos_sale_lines where id = _item_id and receipt_id = r.id for update;
    if not found then raise exception 'Item not found on this receipt'; end if;
    perform log_app_event('sale_item_deleted_by_owner', 'receipts', r.id::text, jsonb_build_object('receipt_no', r.receipt_no, 'reason', left(coalesce(_reason, ''), 200), 'line', to_jsonb(l)));
    delete from pos_sale_lines where id = l.id;
    if l.kind = 'accessory' and l.accessory_id is not null then update accessories set quantity = quantity + l.quantity where id = l.accessory_id; end if;
  end if;
  select (select count(*) from sales where receipt_id = r.id) + (select count(*) from pos_sale_lines where receipt_id = r.id) into left_items;
  if left_items = 0 then
    perform log_app_event('sale_deleted_by_owner', 'receipts', r.id::text, jsonb_build_object('receipt_no', r.receipt_no, 'reason', 'last item removed', 'receipt', to_jsonb(r),
      'shipment', (select to_jsonb(x) from shipments x where x.receipt_id = r.id)));
    delete from shipments where receipt_id = r.id;
    delete from receipts where id = r.id;
    return jsonb_build_object('receipt_no', r.receipt_no, 'deleted', true);
  end if;
  r := _recalc_receipt(r.id);
  return jsonb_build_object('receipt_no', r.receipt_no, 'total', r.total);
end $$;

create or replace function public.owner_delete_sale(_receipt_id uuid, _reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r receipts; l pos_sale_lines; phones int;
begin
  perform _owner_only();
  if length(btrim(coalesce(_reason, ''))) < 3 then raise exception 'Write why this sale is deleted'; end if;
  select * into r from receipts where id = _receipt_id for update;
  if not found then raise exception 'Sale not found'; end if;
  if exists (select 1 from product_returns pr join sales s on s.id = pr.sale_id where s.receipt_id = r.id) then
    raise exception 'This sale has a return / exchange and cannot be deleted';
  end if;
  perform log_app_event('sale_deleted_by_owner', 'receipts', r.id::text, jsonb_build_object('receipt_no', r.receipt_no, 'reason', left(btrim(_reason), 200),
    'receipt', to_jsonb(r),
    'sales', (select coalesce(jsonb_agg(to_jsonb(s)), '[]') from sales s where s.receipt_id = r.id),
    'lines', (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from pos_sale_lines x where x.receipt_id = r.id),
    'shipment', (select to_jsonb(x) from shipments x where x.receipt_id = r.id)));
  update products set status = 'in_stock' where status = 'sold' and id in (select product_id from sales where receipt_id = r.id);
  get diagnostics phones = row_count;
  for l in select * from pos_sale_lines where receipt_id = r.id and kind = 'accessory' and accessory_id is not null loop
    update accessories set quantity = quantity + l.quantity where id = l.accessory_id;
  end loop;
  delete from shipments where receipt_id = r.id;
  delete from pos_sale_lines where receipt_id = r.id;
  delete from sales where receipt_id = r.id;
  delete from receipts where id = r.id;
  return jsonb_build_object('receipt_no', r.receipt_no, 'phones_back_in_stock', phones);
end $$;

revoke all on function public._owner_only() from public, anon, authenticated;
revoke all on function public._recalc_receipt(uuid) from public, anon, authenticated;
revoke all on function public.owner_edit_sale(uuid, text, text, text, jsonb, text) from public, anon;
revoke all on function public.owner_delete_sale_item(uuid, uuid, text, text) from public, anon;
revoke all on function public.owner_delete_sale(uuid, text) from public, anon;
grant execute on function public.owner_edit_sale(uuid, text, text, text, jsonb, text) to authenticated;
grant execute on function public.owner_delete_sale_item(uuid, uuid, text, text) to authenticated;
grant execute on function public.owner_delete_sale(uuid, text) to authenticated;
