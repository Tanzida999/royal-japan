-- Owner/manager fixes for a sale that was entered the wrong way (e.g. an EMS parcel entered as an in-store Cash sale).
-- 1) set_receipt_ems: make the receipt an EMS (international) sale and give it a shipment with the EMS number.
-- 2) set_receipt_payment: change how a (non-COD) sale was paid, so the cash count of the day is right.
-- Both are logged with the old values. Safe to run again.

create or replace function public.set_receipt_ems(_receipt_id uuid, _tracking text, _reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare r receipts; s shipments; t text := nullif(upper(regexp_replace(coalesce(_tracking,''),'[\s-]','','g')),'');
begin
  if not (has_role(auth.uid(),'owner') or has_role(auth.uid(),'manager')) then raise exception 'Only the owner or a manager can change the sale type'; end if;
  select * into r from receipts where id = _receipt_id for update;
  if not found then raise exception 'Receipt not found'; end if;
  if t is not null and t !~ '^[A-Z0-9]{8,40}$' then raise exception 'Check the EMS number (letters and numbers from the EMS receipt)'; end if;
  select * into s from shipments where receipt_id = r.id for update;
  if found and s.cod then raise exception 'This is a COD sale in Japan, not EMS'; end if;
  update receipts set channel = 'online', platform = 'EMS (international)' where id = r.id;
  if found then
    update shipments set platform = 'EMS (international)', carrier = 'EMS', tracking_number = coalesce(t, tracking_number),
      status = case when coalesce(t, tracking_number) is not null and status = 'preparing' then 'shipped' else status end,
      shipped_at = case when coalesce(t, tracking_number) is not null then coalesce(shipped_at, now()) else shipped_at end,
      updated_by = auth.uid(), updated_at = now()
    where id = s.id;
  else
    insert into shipments (receipt_id, shop_id, platform, carrier, tracking_number, status, cod, cod_amount, shipped_at, created_by)
    values (r.id, r.shop_id, 'EMS (international)', 'EMS', t, case when t is null then 'preparing' else 'shipped' end, false, 0,
            case when t is null then null else now() end, auth.uid());
  end if;
  perform log_app_event('sale_changed_to_ems', 'receipts', r.id::text, jsonb_build_object(
    'receipt_no', r.receipt_no, 'old_channel', r.channel, 'old_platform', r.platform, 'tracking', t, 'reason', left(coalesce(_reason,''), 200)));
  return jsonb_build_object('receipt_no', r.receipt_no, 'tracking', t);
end $$;

create or replace function public.set_receipt_payment(_receipt_id uuid, _method text, _reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare r receipts;
begin
  if not (has_role(auth.uid(),'owner') or has_role(auth.uid(),'manager')) then raise exception 'Only the owner or a manager can change the payment'; end if;
  if _method not in ('Cash','Card','PayPay','Bank') then raise exception 'Pick Cash, Card, PayPay or Bank transfer'; end if;
  select * into r from receipts where id = _receipt_id for update;
  if not found then raise exception 'Receipt not found'; end if;
  if coalesce(r.cod, false) then raise exception 'COD sales are paid on delivery; change the shipment instead'; end if;
  update receipts set payment = _method, payment_breakdown = jsonb_build_array(jsonb_build_object('method', _method, 'amount', r.total)),
    paid = r.total, change_due = 0
  where id = r.id;
  update sales set payment = _method where receipt_id = r.id;
  perform log_app_event('sale_payment_changed', 'receipts', r.id::text, jsonb_build_object(
    'receipt_no', r.receipt_no, 'old_payment', r.payment, 'old_breakdown', r.payment_breakdown, 'new_payment', _method, 'reason', left(coalesce(_reason,''), 200)));
  return jsonb_build_object('receipt_no', r.receipt_no, 'payment', _method);
end $$;

revoke all on function public.set_receipt_ems(uuid, text, text) from public, anon;
revoke all on function public.set_receipt_payment(uuid, text, text) from public, anon;
grant execute on function public.set_receipt_ems(uuid, text, text) to authenticated;
grant execute on function public.set_receipt_payment(uuid, text, text) to authenticated;
