-- Sales made earlier but entered later: owner/manager can move a receipt to the real sale day.
-- The staff enters the sale as usual (it gets today's date), then the owner/manager opens it in Sales History
-- and sets the real date. Receipt, phone sales and accessory lines all move together; old and new dates
-- and the reason go to the audit log. Safe to run again.

create or replace function public.set_sale_date(_receipt_id uuid, _day date, _reason text)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare
  r receipts;
  new_at timestamptz;
begin
  if not (has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager')) then raise exception 'Only the owner or a manager can change a sale date'; end if;
  if length(btrim(coalesce(_reason, ''))) < 3 then raise exception 'Write why the date is changed'; end if;
  select * into r from receipts where id = _receipt_id for update;
  if not found then raise exception 'Receipt not found'; end if;
  if _day is null or _day > (now() at time zone 'Asia/Tokyo')::date then raise exception 'The sale date cannot be in the future'; end if;
  if _day < (now() at time zone 'Asia/Tokyo')::date - 62 then raise exception 'Pick a date within the last 2 months'; end if;
  -- keep the time of day, change only the day (Japan time)
  new_at := (_day + (r.created_at at time zone 'Asia/Tokyo')::time) at time zone 'Asia/Tokyo';
  if new_at > now() then new_at := now(); end if;
  update receipts set created_at = new_at where id = r.id;
  update sales set created_at = new_at where receipt_id = r.id;
  update pos_sale_lines set created_at = new_at where receipt_id = r.id;
  perform log_app_event('sale_date_changed', 'receipts', r.id::text, jsonb_build_object(
    'receipt_no', r.receipt_no, 'old', r.created_at, 'new', new_at, 'reason', left(btrim(_reason), 300), 'shop_id', r.shop_id));
  return new_at;
end $$;

revoke all on function public.set_sale_date(uuid, date, text) from public, anon;
grant execute on function public.set_sale_date(uuid, date, text) to authenticated;

notify pgrst, 'reload schema';
