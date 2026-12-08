-- Owner: set how a sale was really paid, with any number of methods (split), including an "other" method name.
-- The amounts must add up to the sale total. Not for COD sales (paid on delivery). Logged with the old payments.
-- Safe to run again.
create or replace function public.owner_set_payments(_receipt_id uuid, _payments jsonb, _reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare r receipts; it jsonb; m text; a bigint; sum_amt bigint := 0; clean jsonb := '[]'::jsonb; first_m text; n int := 0;
begin
  perform _owner_only();
  select * into r from receipts where id = _receipt_id for update;
  if not found then raise exception 'Sale not found'; end if;
  if coalesce(r.cod, false) then raise exception 'COD sales are paid on delivery — the payment cannot be changed here'; end if;
  if jsonb_typeof(_payments) <> 'array' or jsonb_array_length(_payments) = 0 then raise exception 'Add at least one payment'; end if;
  if jsonb_array_length(_payments) > 8 then raise exception 'At most 8 payments'; end if;
  for it in select value from jsonb_array_elements(_payments) loop
    m := btrim(coalesce(it->>'method', ''));
    a := (it->>'amount')::bigint;
    if m = '' or length(m) > 30 then raise exception 'Each payment needs a method name (max 30 letters)'; end if;
    if m = 'COD' then raise exception 'COD cannot be added here'; end if;
    if a is null or a < 0 then raise exception 'Amounts must be 0 or more'; end if;
    if a = 0 then continue; end if;
    if clean @> jsonb_build_array(jsonb_build_object('method', m)) then
      -- same method twice: add the amounts together
      clean := (select jsonb_agg(case when x->>'method' = m then jsonb_build_object('method', m, 'amount', (x->>'amount')::bigint + a) else x end) from jsonb_array_elements(clean) x);
    else
      clean := clean || jsonb_build_array(jsonb_build_object('method', m, 'amount', a));
    end if;
    sum_amt := sum_amt + a;
  end loop;
  if sum_amt <> r.total then raise exception 'Payments add up to ¥% but the sale is ¥%', sum_amt, r.total; end if;
  n := jsonb_array_length(clean);
  first_m := clean->0->>'method';
  update receipts set payment = first_m, payment_breakdown = clean, paid = r.total, change_due = 0 where id = r.id;
  update sales set payment = first_m where receipt_id = r.id;  -- same as checkout: the first method; the full split is in receipts.payment_breakdown
  perform log_app_event('sale_payment_changed', 'receipts', r.id::text, jsonb_build_object('receipt_no', r.receipt_no, 'by', 'owner',
    'old_payment', r.payment, 'old_breakdown', r.payment_breakdown, 'old_paid', r.paid, 'old_change', r.change_due,
    'new_breakdown', clean, 'reason', left(coalesce(_reason, ''), 200)));
  return jsonb_build_object('receipt_no', r.receipt_no, 'payments', clean);
end $$;
revoke all on function public.owner_set_payments(uuid, jsonb, text) from public, anon;
grant execute on function public.owner_set_payments(uuid, jsonb, text) to authenticated;
