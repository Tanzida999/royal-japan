-- Credit card machine (SMBC / KPay) on card payments: kept as "card" next to method "Card" in receipts.payment_breakdown.
-- owner_set_payments now keeps it, and treats SMBC and KPay as different lines. Safe to run again.
create or replace function public.owner_set_payments(_receipt_id uuid, _payments jsonb, _reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare r receipts; it jsonb; m text; c text; a bigint; sum_amt bigint := 0; clean jsonb := '[]'::jsonb; first_m text; key jsonb;
begin
  perform _owner_only();
  select * into r from receipts where id = _receipt_id for update;
  if not found then raise exception 'Sale not found'; end if;
  if coalesce(r.cod, false) then raise exception 'COD sales are paid on delivery — the payment cannot be changed here'; end if;
  if jsonb_typeof(_payments) <> 'array' or jsonb_array_length(_payments) = 0 then raise exception 'Add at least one payment'; end if;
  if jsonb_array_length(_payments) > 8 then raise exception 'At most 8 payments'; end if;
  for it in select value from jsonb_array_elements(_payments) loop
    m := btrim(coalesce(it->>'method', ''));
    c := nullif(btrim(coalesce(it->>'card', '')), '');
    a := (it->>'amount')::bigint;
    if m = '' or length(m) > 30 then raise exception 'Each payment needs a method name (max 30 letters)'; end if;
    if m = 'COD' then raise exception 'COD cannot be added here'; end if;
    if m = 'Card' and (c is null or c not in ('SMBC', 'KPay')) then raise exception 'Credit card: pick SMBC or KPay'; end if;
    if m <> 'Card' then c := null; end if;
    if a is null or a < 0 then raise exception 'Amounts must be 0 or more'; end if;
    if a = 0 then continue; end if;
    key := case when c is null then jsonb_build_object('method', m) else jsonb_build_object('method', m, 'card', c) end;
    if exists (select 1 from jsonb_array_elements(clean) x where x->>'method' = m and coalesce(x->>'card', '') = coalesce(c, '')) then
      clean := (select jsonb_agg(case when x->>'method' = m and coalesce(x->>'card', '') = coalesce(c, '') then x || jsonb_build_object('amount', (x->>'amount')::bigint + a) else x end) from jsonb_array_elements(clean) x);
    else
      clean := clean || jsonb_build_array(key || jsonb_build_object('amount', a));
    end if;
    sum_amt := sum_amt + a;
  end loop;
  if sum_amt <> r.total then raise exception 'Payments add up to ¥% but the sale is ¥%', sum_amt, r.total; end if;
  first_m := clean->0->>'method';
  update receipts set payment = first_m, payment_breakdown = clean, paid = r.total, change_due = 0 where id = r.id;
  update sales set payment = first_m where receipt_id = r.id;
  perform log_app_event('sale_payment_changed', 'receipts', r.id::text, jsonb_build_object('receipt_no', r.receipt_no, 'by', 'owner',
    'old_payment', r.payment, 'old_breakdown', r.payment_breakdown, 'old_paid', r.paid, 'old_change', r.change_due,
    'new_breakdown', clean, 'reason', left(coalesce(_reason, ''), 200)));
  return jsonb_build_object('receipt_no', r.receipt_no, 'payments', clean);
end $$;
revoke all on function public.owner_set_payments(uuid, jsonb, text) from public, anon;
grant execute on function public.owner_set_payments(uuid, jsonb, text) to authenticated;
