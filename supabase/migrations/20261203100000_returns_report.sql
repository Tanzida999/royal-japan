-- Monthly returns / exchanges / refunds report with the tracking of each returned phone
-- (where it is now: in repair, repaired back in stock, sold again …). Owner/manager see every shop,
-- staff see returns of their shop. Safe to run again.
create or replace function public.returns_report(_from date, _to date)
returns table (
  return_id uuid, returned_at timestamptz, kind text, reason text, refund_amount integer, refund_method text,
  shop text, taken_by text, receipt_no text, sold_at timestamptz, sale_price integer, sold_by text,
  product_id uuid, product_code text, imei text, phone text,
  now_status text, now_shop text, repaired_at timestamptz, repair_note text,
  resold_receipt text, resold_at timestamptz, resold_price integer, tracked boolean
) language sql stable security definer set search_path = public as $$
  select r.id, r.created_at, r.kind, r.reason, r.refund_amount, r.refund_method,
    sh.name, coalesce(pb.name, 'System'), s.receipt_no, s.created_at, s.sale_price, coalesce(ps.name, s.staff_code, '—'),
    p.id, p.product_code, p.imei, concat_ws(' ', m.brand, m.model, p.storage, p.color),
    p.status, cs.name,
    rep.created_at, rep.new_values->>'note',
    s2.receipt_no, s2.created_at, s2.sale_price,
    -- tracked = the phone still exists, the old sale is marked returned, and the phone is somewhere known
    (p.id is not null and s.returned_at is not null and p.status in ('in_repair', 'in_stock', 'in_transit', 'sold')
      and (p.status <> 'sold' or s2.id is not null))
  from product_returns r
  join sales s on s.id = r.sale_id
  left join products p on p.id = r.product_id
  left join models m on m.id = p.model_id
  left join shops sh on sh.id = r.shop_id
  left join shops cs on cs.id = p.current_shop_id
  left join profiles pb on pb.id = r.created_by
  left join profiles ps on ps.id = s.sold_by
  left join lateral (select l.created_at, l.new_values from audit_log l
    where l.action = 'repair_done' and l.record_id = r.product_id::text and l.created_at >= r.created_at
    order by l.created_at limit 1) rep on true
  left join lateral (select x.id, x.receipt_no, x.created_at, x.sale_price from sales x
    where x.product_id = r.product_id and x.created_at > r.created_at and x.returned_at is null
    order by x.created_at limit 1) s2 on true
  where auth.uid() is not null
    and (r.created_at at time zone 'Asia/Tokyo')::date between _from and _to
    and (has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager') or works_at_shop(r.shop_id))
  order by r.created_at desc
$$;
revoke all on function public.returns_report(date, date) from public, anon;
grant execute on function public.returns_report(date, date) to authenticated;
notify pgrst, 'reload schema';
