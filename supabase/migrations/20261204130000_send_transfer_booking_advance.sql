-- 1) Send a phone from your stock to another shop (with a note). Until now a shop could only REQUEST a phone from another shop.
-- 2) Transfers have a note (why / for whom).
-- 3) Bookings: the owner sets how many days a phone may be held (app_settings.booking_max_days, default 5),
--    and the advance money the customer paid is recorded on the booking (amount + method).
-- Safe to run again.

alter table public.transfers add column if not exists note text;
do $$ begin
  alter table public.transfers add constraint transfers_note_len check (note is null or length(note) <= 300);
exception when duplicate_object then null; end $$;

alter table public.product_bookings add column if not exists advance_amount integer not null default 0;
alter table public.product_bookings add column if not exists advance_method text;
do $$ begin
  alter table public.product_bookings add constraint product_bookings_advance_chk check (advance_amount between 0 and 10000000 and (advance_method is null or advance_method in ('Cash','Card','PayPay','Bank')));
exception when duplicate_object then null; end $$;

alter table public.app_settings add column if not exists booking_max_days integer not null default 5;
do $$ begin
  alter table public.app_settings add constraint app_settings_booking_days_chk check (booking_max_days between 1 and 60);
exception when duplicate_object then null; end $$;
insert into public.app_settings (id) values (true) on conflict (id) do nothing;

-- owner: how long a phone may be booked
create or replace function public.set_booking_max_days(_days integer)
returns integer language plpgsql security definer set search_path = public as $$
declare old integer;
begin
  if not has_role(auth.uid(), 'owner') then raise exception 'Only the owner can change the booking time'; end if;
  if _days is null or _days < 1 or _days > 60 then raise exception 'Pick 1 to 60 days'; end if;
  select booking_max_days into old from app_settings where id = true;
  update app_settings set booking_max_days = _days where id = true;
  perform log_app_event('booking_max_days_changed', 'app_settings', 'true', jsonb_build_object('old', old, 'new', _days));
  return _days;
end $$;

-- booking with advance money; the hold time is counted from the first booking (extending cannot make it longer)
create or replace function public.book_product(_product_id uuid, _customer text, _customer_phone text, _until timestamptz, _note text, _advance integer, _advance_method text)
returns public.product_bookings language plpgsql security definer set search_path = public as $$
declare p products; b product_bookings; old product_bookings; maxd integer; start_at timestamptz;
  adv integer := greatest(coalesce(_advance, 0), 0); m text := nullif(btrim(coalesce(_advance_method, '')), '');
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select * into p from products where id = _product_id for update;
  if not found then raise exception 'Phone not found'; end if;
  if p.status <> 'in_stock' then raise exception 'Only a phone in stock can be booked'; end if;
  if not works_at_shop(p.current_shop_id) then raise exception 'Only the shop that has this phone can book it'; end if;
  if length(btrim(coalesce(_customer, ''))) = 0 then raise exception 'Write the customer name'; end if;
  if _until is null or _until <= now() then raise exception 'Pick a time in the future'; end if;
  if adv > 10000000 then raise exception 'Advance is too large'; end if;
  if adv > 0 and (m is null or m not in ('Cash','Card','PayPay','Bank')) then raise exception 'Pick how the advance was paid'; end if;
  if adv = 0 then m := null; end if;
  select coalesce(booking_max_days, 5) into maxd from app_settings where id = true;
  maxd := coalesce(maxd, 5);
  select * into old from product_bookings where product_id = p.id;
  start_at := coalesce(case when old.booked_until > now() then old.created_at end, now());
  if _until > start_at + make_interval(days => maxd) then
    raise exception 'A booking can be at most % days (until %)', maxd, to_char((start_at + make_interval(days => maxd)) at time zone 'Asia/Tokyo', 'MM/DD HH24:MI');
  end if;
  if exists (select 1 from transfers where product_id = p.id and status in ('requested', 'accepted')) then
    raise exception 'This phone has an open transfer. Finish or reject it first';
  end if;
  insert into product_bookings (product_id, customer, customer_phone, note, booked_until, shop_id, booked_by, advance_amount, advance_method)
  values (p.id, btrim(_customer), btrim(coalesce(_customer_phone, '')), btrim(coalesce(_note, '')), _until, p.current_shop_id, auth.uid(), adv, m)
  on conflict (product_id) do update set customer = excluded.customer, customer_phone = excluded.customer_phone, note = excluded.note,
    booked_until = excluded.booked_until, shop_id = excluded.shop_id, booked_by = excluded.booked_by,
    advance_amount = excluded.advance_amount, advance_method = excluded.advance_method,
    created_at = case when product_bookings.booked_until > now() then product_bookings.created_at else now() end
  returning * into b;
  perform log_app_event('product_booked', 'products', p.id::text, jsonb_build_object('product_id', p.id, 'product_code', p.product_code,
    'customer', b.customer, 'until', b.booked_until, 'note', b.note, 'advance', b.advance_amount, 'advance_method', b.advance_method,
    'shop_id', p.current_shop_id, 'changed_from', to_jsonb(old)));
  return b;
end $$;

-- the old 5-argument call keeps working (no advance)
create or replace function public.book_product(_product_id uuid, _customer text, _customer_phone text, _until timestamptz, _note text)
returns public.product_bookings language sql security definer set search_path = public as $$
  select public.book_product(_product_id, _customer, _customer_phone, _until, _note, 0, null);
$$;

-- send a phone from your shop to another shop: goes straight to "on the way"; the other shop receives it as usual
create or replace function public.send_transfer(_product_id uuid, _to_shop_id uuid, _note text default '')
returns public.transfers language plpgsql security definer set search_path = public as $$
declare p products; t transfers; b product_bookings;
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select * into p from products where id = _product_id for update;
  if not found then raise exception 'Phone not found'; end if;
  if not (has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager') or works_at_shop(p.current_shop_id)) then
    raise exception 'Only the shop that has this phone can send it';
  end if;
  if p.status <> 'in_stock' then raise exception 'This phone is not in stock (it is %)', replace(p.status, '_', ' '); end if;
  if _to_shop_id is null or not exists (select 1 from shops where id = _to_shop_id) then raise exception 'Pick the shop to send it to'; end if;
  if p.current_shop_id = _to_shop_id then raise exception 'This phone is already in that shop'; end if;
  select * into b from product_bookings where product_id = p.id and booked_until > now();
  if found then
    raise exception 'This phone is booked for % until % — end the booking first', b.customer, to_char(b.booked_until at time zone 'Asia/Tokyo', 'MM/DD HH24:MI');
  end if;
  if exists (select 1 from transfers where product_id = p.id and status in ('requested', 'accepted')) then
    raise exception 'This phone already has an open transfer. See Transfers';
  end if;
  insert into transfers (product_id, from_shop_id, to_shop_id, requested_by, status, accepted_by, accepted_at, note)
  values (p.id, p.current_shop_id, _to_shop_id, auth.uid(), 'accepted', auth.uid(), now(), left(nullif(btrim(coalesce(_note, '')), ''), 300))
  returning * into t;
  update products set status = 'in_transit' where id = p.id;
  perform log_app_event('transfer_sent', 'transfers', t.id::text, jsonb_build_object('product_id', p.id, 'product_code', p.product_code,
    'from_shop_id', t.from_shop_id, 'to_shop_id', t.to_shop_id, 'note', t.note));
  return t;
end $$;

-- add / change the note of a transfer (either shop, or owner/manager)
create or replace function public.set_transfer_note(_transfer_id uuid, _note text)
returns public.transfers language plpgsql security definer set search_path = public as $$
declare t transfers;
begin
  select * into t from transfers where id = _transfer_id for update;
  if not found then raise exception 'Transfer not found'; end if;
  if not (has_role(auth.uid(), 'owner') or has_role(auth.uid(), 'manager') or works_at_shop(t.from_shop_id) or works_at_shop(t.to_shop_id)) then
    raise exception 'Not allowed';
  end if;
  update transfers set note = left(nullif(btrim(coalesce(_note, '')), ''), 300) where id = t.id returning * into t;
  return t;
end $$;

revoke all on function public.set_booking_max_days(integer) from public, anon;
revoke all on function public.book_product(uuid, text, text, timestamptz, text, integer, text) from public, anon;
revoke all on function public.send_transfer(uuid, uuid, text) from public, anon;
revoke all on function public.set_transfer_note(uuid, text) from public, anon;
grant execute on function public.set_booking_max_days(integer) to authenticated;
grant execute on function public.book_product(uuid, text, text, timestamptz, text, integer, text) to authenticated;
grant execute on function public.book_product(uuid, text, text, timestamptz, text) to authenticated;
grant execute on function public.send_transfer(uuid, uuid, text) to authenticated;
grant execute on function public.set_transfer_note(uuid, text) to authenticated;
