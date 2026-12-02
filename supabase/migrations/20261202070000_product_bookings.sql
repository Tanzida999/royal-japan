-- "Booked": a phone kept for a customer. While booked (until the chosen time) other shops cannot request it,
-- and New Sale warns before selling it. Selling the phone ends the booking. Safe to run again.

create table if not exists public.product_bookings (
  product_id uuid primary key references public.products(id) on delete cascade,
  customer text not null check (length(btrim(customer)) between 1 and 100),
  customer_phone text not null default '' check (length(customer_phone) <= 30),
  note text not null default '' check (length(note) <= 300),
  booked_until timestamptz not null,
  shop_id uuid references public.shops(id),
  booked_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
alter table public.product_bookings enable row level security;
grant select on public.product_bookings to authenticated;
drop policy if exists "read bookings" on public.product_bookings;
create policy "read bookings" on public.product_bookings for select to authenticated using (true);

create or replace function public.book_product(_product_id uuid, _customer text, _customer_phone text, _until timestamptz, _note text)
returns public.product_bookings language plpgsql security definer set search_path = public as $$
declare p products; b product_bookings; old product_bookings;
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select * into p from products where id = _product_id for update;
  if not found then raise exception 'Phone not found'; end if;
  if p.status <> 'in_stock' then raise exception 'Only a phone in stock can be booked'; end if;
  if not works_at_shop(p.current_shop_id) then raise exception 'Only the shop that has this phone can book it'; end if;
  if length(btrim(coalesce(_customer, ''))) = 0 then raise exception 'Write the customer name'; end if;
  if _until is null or _until <= now() then raise exception 'Pick a time in the future'; end if;
  select * into old from product_bookings where product_id = p.id;
  -- at most 5 days, counted from when the phone was first booked (changing the booking cannot make it longer)
  if _until > coalesce(case when old.booked_until > now() then old.created_at end, now()) + interval '5 days' then
    raise exception 'A booking can be at most 5 days (until %)',
      to_char((coalesce(case when old.booked_until > now() then old.created_at end, now()) + interval '5 days') at time zone 'Asia/Tokyo', 'MM/DD HH24:MI');
  end if;
  if exists (select 1 from transfers where product_id = p.id and status in ('requested', 'accepted')) then
    raise exception 'This phone has an open transfer. Finish or reject it first';
  end if;
  insert into product_bookings (product_id, customer, customer_phone, note, booked_until, shop_id, booked_by)
  values (p.id, btrim(_customer), btrim(coalesce(_customer_phone, '')), btrim(coalesce(_note, '')), _until, p.current_shop_id, auth.uid())
  on conflict (product_id) do update set customer = excluded.customer, customer_phone = excluded.customer_phone, note = excluded.note,
    booked_until = excluded.booked_until, shop_id = excluded.shop_id, booked_by = excluded.booked_by,
    created_at = case when product_bookings.booked_until > now() then product_bookings.created_at else now() end
  returning * into b;
  perform log_app_event('product_booked', 'products', p.id::text, jsonb_build_object('product_id', p.id, 'product_code', p.product_code,
    'customer', b.customer, 'until', b.booked_until, 'note', b.note, 'shop_id', p.current_shop_id, 'changed_from', to_jsonb(old)));
  return b;
end $$;

create or replace function public.unbook_product(_product_id uuid, _reason text)
returns void language plpgsql security definer set search_path = public as $$
declare b product_bookings; p products;
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select * into b from product_bookings where product_id = _product_id;
  if not found then return; end if;
  select * into p from products where id = _product_id;
  if not (works_at_shop(b.shop_id) or works_at_shop(p.current_shop_id)) then raise exception 'Only the shop that booked it can cancel the booking'; end if;
  delete from product_bookings where product_id = _product_id;
  perform log_app_event('product_unbooked', 'products', _product_id::text, jsonb_build_object('product_id', _product_id, 'product_code', p.product_code,
    'customer', b.customer, 'reason', left(btrim(coalesce(_reason, '')), 300), 'shop_id', b.shop_id));
end $$;

-- other shops cannot request a booked phone
create or replace function public.block_booked_transfer()
returns trigger language plpgsql security definer set search_path = public as $$
declare b product_bookings;
begin
  select * into b from product_bookings where product_id = new.product_id and booked_until > now();
  if found then
    raise exception 'Booked for % until % — cannot be transferred', b.customer, to_char(b.booked_until at time zone 'Asia/Tokyo', 'MM/DD HH24:MI');
  end if;
  return new;
end $$;
drop trigger if exists block_booked_transfer on public.transfers;
create trigger block_booked_transfer before insert on public.transfers for each row execute function public.block_booked_transfer();

-- selling the phone ends its booking
create or replace function public.end_booking_on_sale()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from product_bookings where product_id = new.product_id;
  return new;
end $$;
drop trigger if exists end_booking_on_sale on public.sales;
create trigger end_booking_on_sale after insert on public.sales for each row execute function public.end_booking_on_sale();

revoke all on function public.book_product(uuid, text, text, timestamptz, text), public.unbook_product(uuid, text) from public, anon;
grant execute on function public.book_product(uuid, text, text, timestamptz, text), public.unbook_product(uuid, text) to authenticated;
notify pgrst, 'reload schema';
