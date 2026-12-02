-- The life of one phone, in plain words: added, every change, photos, labels, transfers, sale, corrections.
-- Readable by owner/manager and by staff of any shop the phone belonged to or was transferred between.
-- Costs appear only for the owner. Built from audit_log (written by triggers), so nothing new is recorded. Safe to run again.

create or replace function public.product_timeline(_product_id uuid)
returns table (at timestamptz, kind text, title text, detail text, who text, shop text)
language plpgsql stable security definer set search_path = public as $$
declare
  p products;
  owner boolean := has_role(auth.uid(), 'owner');
  priv boolean := has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager');
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select * into p from products where id = _product_id;
  if not found then
    -- deleted phones: only the owner sees what is left in the log
    if not owner then raise exception 'Phone not found'; end if;
  elsif not priv and not (works_at_shop(p.shop_id) or works_at_shop(p.current_shop_id)
        or exists (select 1 from transfers t where t.product_id = p.id and (works_at_shop(t.from_shop_id) or works_at_shop(t.to_shop_id)))) then
    raise exception 'This phone never belonged to your shop';
  end if;

  return query
  with a as (
    select l.* from audit_log l
    where l.record_id = _product_id::text
       or (p.product_code is not null and l.record_id = p.product_code)
       or l.new_values->>'product_id' = _product_id::text
  ),
  sn as (select id::text sid, name from shops),
  ev as (
    -- phone added
    select l.created_at, 'added'::text k, 'Added to stock'::text t,
      concat_ws(' · ', 'Price ¥' || to_char((l.new_values->>'selling_price')::int, 'FM999,999,999'),
        nullif(l.new_values->>'condition',''), case when l.new_values->>'battery_health' is not null then 'Battery ' || (l.new_values->>'battery_health') || '%' end,
        'IMEI ' || (l.new_values->>'imei')) d,
      l.user_name w, l.shop_id
    from a l where l.table_name = 'products' and l.action = 'insert'
    union all
    -- changes to the phone (one line per save, listing what changed)
    select l.created_at,
      case when l.new_values->>'status' is distinct from l.old_values->>'status' and l.new_values->>'status' = 'sold' then 'sold_flag'
           when l.new_values->>'current_shop_id' is distinct from l.old_values->>'current_shop_id' then 'moved'
           else 'changed' end,
      case when l.new_values->>'status' is distinct from l.old_values->>'status' and l.new_values->>'status' = 'sold' then 'Marked sold'
           when l.new_values->>'current_shop_id' is distinct from l.old_values->>'current_shop_id' then 'Moved to another shop'
           when l.new_values->>'status' is distinct from l.old_values->>'status' then 'Status changed'
           else 'Details changed' end,
      (select string_agg(x, ' · ') from (
        select case f
          when 'selling_price' then 'Price ¥' || to_char((l.old_values->>f)::int, 'FM999,999,999') || ' → ¥' || to_char((l.new_values->>f)::int, 'FM999,999,999')
          when 'status' then 'Status ' || replace(coalesce(l.old_values->>f,'—'),'_',' ') || ' → ' || replace(coalesce(l.new_values->>f,'—'),'_',' ')
          when 'current_shop_id' then 'Shop ' || coalesce((select name from sn where sid = l.old_values->>f),'—') || ' → ' || coalesce((select name from sn where sid = l.new_values->>f),'—')
          when 'model_id' then 'Model changed'
          when 'battery_health' then 'Battery ' || coalesce(l.old_values->>f,'—') || ' → ' || coalesce(l.new_values->>f,'—')
          when 'tracking_number' then 'Tracking ' || coalesce(l.new_values->>'carrier','') || ' ' || coalesce(l.new_values->>f,'removed')
          when 'specs' then 'Specs (battery / RAM / CPU) updated'
          when 'show_on_website' then case when (l.new_values->>f)::boolean then 'Shown on website' else 'Hidden from website' end
          else initcap(replace(f,'_',' ')) || ' ' || coalesce(l.old_values->>f,'—') || ' → ' || coalesce(l.new_values->>f,'—') end x
        from unnest(array['selling_price','status','current_shop_id','imei','imei2','model_id','storage','color','condition','battery_health','tracking_number','specs','show_on_website']) f
        where l.new_values->f is distinct from l.old_values->f) q),
      l.user_name, l.shop_id
    from a l where l.table_name = 'products' and l.action = 'update'
      and exists (select 1 from unnest(array['selling_price','status','current_shop_id','imei','imei2','model_id','storage','color','condition','battery_health','tracking_number','specs','show_on_website']) f where l.new_values->f is distinct from l.old_values->f)
    union all
    -- photos
    select l.created_at, 'photo', 'Photo added', null, l.user_name, l.shop_id from a l where l.table_name = 'product_photos' and l.action = 'insert'
    union all
    -- transfers
    select l.created_at, 'transfer',
      case when l.action = 'insert' then 'Transfer requested'
           else case l.new_values->>'status' when 'accepted' then 'Transfer accepted · sent (in transit)' when 'received' then 'Transfer received'
             when 'rejected' then 'Transfer rejected' when 'cancelled' then 'Transfer cancelled' else 'Transfer ' || coalesce(l.new_values->>'status','updated') end end,
      concat_ws(' · ', coalesce((select name from sn where sid = l.new_values->>'from_shop_id'),'?') || ' → ' || coalesce((select name from sn where sid = l.new_values->>'to_shop_id'),'?'),
        nullif(l.new_values->>'reject_reason',''), nullif(l.new_values->>'cancel_reason','')),
      l.user_name, l.shop_id
    from a l where l.table_name = 'transfers' and (l.action = 'insert' or l.new_values->>'status' is distinct from l.old_values->>'status')
    union all
    -- sale
    select l.created_at, 'sale', 'Sold',
      concat_ws(' · ', 'Sold for ¥' || to_char((l.new_values->>'sale_price')::int, 'FM999,999,999'),
        case when coalesce((l.new_values->>'item_price')::int, 0) > coalesce((l.new_values->>'sale_price')::int, 0) then 'Set price ¥' || to_char((l.new_values->>'item_price')::int, 'FM999,999,999') || ', discount ¥' || to_char((l.new_values->>'item_price')::int - (l.new_values->>'sale_price')::int, 'FM999,999,999') end,
        nullif(l.new_values->>'receipt_no',''), nullif(l.new_values->>'payment','')),
      l.user_name, l.shop_id
    from a l where l.table_name = 'sales' and l.action = 'insert'
    union all
    -- cost (owner only)
    select l.created_at, 'cost', case when l.action = 'insert' then 'Purchase cost recorded' else 'Purchase cost changed' end,
      concat_ws(' → ', case when l.action = 'update' then '¥' || to_char((l.old_values->>'purchase_price')::int, 'FM999,999,999') end, '¥' || to_char((l.new_values->>'purchase_price')::int, 'FM999,999,999')), l.user_name, l.shop_id
    from a l where owner and l.table_name = 'product_costs' and l.action in ('insert', 'update')
    union all
    -- other recorded actions
    select l.created_at, l.action,
      case l.action when 'label_printed' then 'Label printed' when 'product_deleted' then 'Phone deleted'
        when 'double_entry_removed' then 'Removed as double entry' when 'double_entry_checked' then 'Checked: not a double entry'
        when 'receipt_reprinted' then 'Receipt printed' when 'product_booked' then 'Booked for a customer'
        when 'product_unbooked' then 'Booking ended' else initcap(replace(l.action,'_',' ')) end,
      nullif(concat_ws(' · ', nullif(l.new_values->>'customer',''),
        case when l.action = 'product_booked' then 'until ' || to_char((l.new_values->>'until')::timestamptz at time zone 'Asia/Tokyo', 'MM/DD HH24:MI') end,
        nullif(l.new_values->>'note',''), nullif(l.new_values->>'reason','')), ''), l.user_name, l.shop_id
    from a l where l.action in ('label_printed','product_deleted','double_entry_removed','double_entry_checked','product_booked','product_unbooked')
  )
  select ev.created_at, ev.k, ev.t, ev.d, coalesce(ev.w, 'System'), (select name from shops s where s.id = ev.shop_id)
  from ev
  where ev.k <> 'sold_flag'            -- the sale line already says it
  order by ev.created_at, ev.k;
end $$;
revoke all on function public.product_timeline(uuid) from public, anon;
grant execute on function public.product_timeline(uuid) to authenticated;

-- find any phone (in stock, in transit, sold, held) by product code, IMEI 1 or IMEI 2
create or replace function public.lookup_product(_code text)
returns table (id uuid, product_code text, imei text, status text, model text, shop text)
language sql stable security definer set search_path = public as $$
  select p.id, p.product_code, p.imei, p.status, m.brand || ' ' || m.model || ' ' || coalesce(p.storage,''), s.name
  from products p join models m on m.id = p.model_id left join shops s on s.id = p.current_shop_id
  where auth.uid() is not null
    and upper(btrim(_code)) in (upper(p.product_code), p.imei, coalesce(p.imei2, '-'))
  limit 5
$$;
revoke all on function public.lookup_product(text) from public, anon;
grant execute on function public.lookup_product(text) to authenticated;
notify pgrst, 'reload schema';
