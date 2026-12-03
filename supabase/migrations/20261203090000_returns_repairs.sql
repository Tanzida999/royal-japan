-- Returns, exchanges and repairs. A sold phone the customer brings back stays in the system:
-- the sale is marked returned (no longer counted in sales/profit), the money given back is recorded as a refund
-- (shown in the day's close report), and the phone goes to "In repair" at the shop that took it back.
-- When the repair is finished the phone goes back to stock and can be sold again. Safe to run again.

-- 1) phone status "in_repair" (not sellable, not on the website) and the current repair reason
alter table public.products drop constraint if exists products_status_check;
alter table public.products add constraint products_status_check check (status in ('in_stock', 'in_transit', 'sold', 'in_repair'));
alter table public.products add column if not exists repair_reason text check (repair_reason is null or length(repair_reason) <= 300);

-- 2) a sale can be returned; a repaired phone can then be sold again (only one active sale per phone)
alter table public.sales add column if not exists returned_at timestamptz;
alter table public.sales drop constraint if exists sales_product_id_key;
create unique index if not exists sales_product_active_key on public.sales (product_id) where returned_at is null;

-- 3) the return record
create table if not exists public.product_returns (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id),
  product_id uuid not null references public.products(id),
  receipt_no text,
  shop_id uuid references public.shops(id),
  kind text not null check (kind in ('exchange', 'refund')),
  reason text not null check (length(btrim(reason)) between 2 and 300),
  refund_amount integer not null default 0 check (refund_amount >= 0),
  refund_method text check (refund_method is null or refund_method in ('Cash', 'Card', 'PayPay', 'Bank')),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists product_returns_shop_day on public.product_returns (shop_id, created_at);
alter table public.product_returns enable row level security;
grant select on public.product_returns to authenticated;
drop policy if exists "read returns" on public.product_returns;
create policy "read returns" on public.product_returns for select to authenticated
  using (has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager') or works_at_shop(shop_id));

-- 4) take a sold phone back (exchange or refund); it goes to "In repair" at the shop that takes it back
create or replace function public.return_sale(_sale_id uuid, _kind text, _reason text, _refund integer, _method text, _shop uuid)
returns public.product_returns language plpgsql security definer set search_path = public as $$
declare s sales; p products; r product_returns; here uuid; priv boolean := has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager');
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select * into s from sales where id = _sale_id for update;
  if not found then raise exception 'Sale not found'; end if;
  if s.returned_at is not null then raise exception 'This sale was already returned'; end if;
  here := coalesce(_shop, s.shop_id);
  if not (priv or works_at_shop(here)) then raise exception 'Only staff of the shop taking the phone back can do this'; end if;
  if _kind not in ('exchange', 'refund') then raise exception 'Choose exchange or refund'; end if;
  if length(btrim(coalesce(_reason, ''))) < 2 then raise exception 'Write what is wrong with the phone'; end if;
  if _refund is null or _refund < 0 or _refund > s.sale_price then
    raise exception 'Money back must be between ¥0 and the sale price ¥%', to_char(s.sale_price, 'FM999,999,999');
  end if;
  if _refund > 0 and coalesce(_method, '') not in ('Cash', 'Card', 'PayPay', 'Bank') then raise exception 'Choose how the money is given back'; end if;
  select * into p from products where id = s.product_id for update;
  if not found then raise exception 'Phone not found'; end if;
  if p.status <> 'sold' then raise exception 'This phone is not marked as sold (now: %)', replace(p.status, '_', ' '); end if;

  update sales set returned_at = now() where id = s.id;
  update products set status = 'in_repair', current_shop_id = here, repair_reason = left(btrim(_reason), 300) where id = p.id;
  insert into product_returns (sale_id, product_id, receipt_no, shop_id, kind, reason, refund_amount, refund_method, created_by)
  values (s.id, p.id, s.receipt_no, here, _kind, left(btrim(_reason), 300), _refund, case when _refund > 0 then _method end, auth.uid())
  returning * into r;
  perform log_app_event('product_returned', 'products', p.id::text, jsonb_build_object('product_id', p.id, 'product_code', p.product_code,
    'receipt_no', s.receipt_no, 'kind', _kind, 'reason', r.reason, 'refund', _refund, 'method', r.refund_method, 'sale_price', s.sale_price, 'shop_id', here));
  return r;
end $$;

-- 5) a phone in stock found faulty: send it to repair
create or replace function public.send_to_repair(_product_id uuid, _reason text)
returns void language plpgsql security definer set search_path = public as $$
declare p products;
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select * into p from products where id = _product_id for update;
  if not found then raise exception 'Phone not found'; end if;
  if p.status <> 'in_stock' then raise exception 'Only a phone in stock can be sent to repair'; end if;
  if not (has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager') or works_at_shop(p.current_shop_id)) then raise exception 'Only the shop that has this phone can do this'; end if;
  if length(btrim(coalesce(_reason, ''))) < 2 then raise exception 'Write what is wrong with the phone'; end if;
  if exists (select 1 from transfers where product_id = p.id and status in ('requested', 'accepted')) then raise exception 'This phone has an open transfer. Finish or reject it first'; end if;
  update products set status = 'in_repair', repair_reason = left(btrim(_reason), 300) where id = p.id;
  perform log_app_event('sent_to_repair', 'products', p.id::text, jsonb_build_object('product_id', p.id, 'product_code', p.product_code, 'reason', left(btrim(_reason), 300), 'shop_id', p.current_shop_id));
end $$;

-- 6) repair finished: back to stock (optionally a new selling price; a repair cost is added to the phone's cost)
create or replace function public.repair_done(_product_id uuid, _note text, _repair_cost integer, _new_price integer)
returns void language plpgsql security definer set search_path = public as $$
declare p products;
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select * into p from products where id = _product_id for update;
  if not found then raise exception 'Phone not found'; end if;
  if p.status <> 'in_repair' then raise exception 'This phone is not in repair'; end if;
  if not (has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager') or works_at_shop(p.current_shop_id)) then raise exception 'Only the shop that has this phone can do this'; end if;
  if coalesce(_repair_cost, 0) < 0 or coalesce(_repair_cost, 0) > 1000000 then raise exception 'Repair cost looks wrong'; end if;
  if _new_price is not null and (_new_price < 1 or _new_price > 10000000) then raise exception 'Selling price looks wrong'; end if;
  update products set status = 'in_stock', repair_reason = null, selling_price = coalesce(_new_price, selling_price) where id = p.id;
  if coalesce(_repair_cost, 0) > 0 then
    update product_costs set purchase_price = purchase_price + _repair_cost where product_id = p.id;
  end if;
  perform log_app_event('repair_done', 'products', p.id::text, jsonb_build_object('product_id', p.id, 'product_code', p.product_code,
    'reason', p.repair_reason, 'note', left(btrim(coalesce(_note, '')), 300), 'repair_cost', coalesce(_repair_cost, 0),
    'old_price', p.selling_price, 'new_price', _new_price, 'shop_id', p.current_shop_id));
end $$;

revoke all on function public.return_sale(uuid, text, text, integer, text, uuid), public.send_to_repair(uuid, text), public.repair_done(uuid, text, integer, integer) from public, anon;
grant execute on function public.return_sale(uuid, text, text, integer, text, uuid), public.send_to_repair(uuid, text), public.repair_done(uuid, text, integer, integer) to authenticated;

-- 7) close report: money given back that day, and cash refunds taken out of the expected cash
do $do$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.proname = 'register_summary' and p.pronamespace = 'public'::regnamespace order by p.oid desc limit 1;
  if d is not null and position('''refunds'',0' in d) > 0 then
    d := replace(d, '''refunds'',0', '''refunds'',coalesce((select sum(pr.refund_amount) from product_returns pr where pr.shop_id=_shop and (pr.created_at at time zone ''Asia/Tokyo'')::date=_day),0)');
    d := replace(d, '''expected'',coalesce(float,0)+cash+money_in-money_out', '''expected'',coalesce(float,0)+cash+money_in-money_out-coalesce((select sum(pr.refund_amount) from product_returns pr where pr.shop_id=_shop and pr.refund_method=''Cash'' and (pr.created_at at time zone ''Asia/Tokyo'')::date=_day),0)');
    execute d;
  end if;
end $do$;

-- 8) phone history: show returns and repairs
do $do$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.proname = 'product_timeline' and p.pronamespace = 'public'::regnamespace order by p.oid desc limit 1;
  if d is not null and position('product_returned' in d) = 0 then
    d := replace(d, 'when ''product_unbooked'' then ''Booking ended''', 'when ''product_unbooked'' then ''Booking ended'' when ''product_returned'' then ''Returned by the customer'' when ''sent_to_repair'' then ''Sent to repair'' when ''repair_done'' then ''Repair done · back in stock''');
    d := replace(d, '''product_booked'',''product_unbooked'')', '''product_booked'',''product_unbooked'',''product_returned'',''sent_to_repair'',''repair_done'')');
    execute d;
  end if;
end $do$;

notify pgrst, 'reload schema';
