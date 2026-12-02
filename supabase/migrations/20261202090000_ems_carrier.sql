-- EMS (Japan Post international express) as a carrier for phones and online-sale shipments. Safe to run again.
create or replace function public.set_product_tracking(_product_id uuid, _carrier text, _tracking_number text)
returns public.products language plpgsql security definer set search_path = public as $$
declare p public.products; c text := nullif(trim(coalesce(_carrier,'')),''); t text := nullif(upper(regexp_replace(coalesce(_tracking_number,''),'\s','','g')),'');
begin
  if auth.uid() is null or not can_edit_product(_product_id) then raise exception 'Not allowed'; end if;
  if c is not null and c not in ('Japan Post','EMS','Yamato','Sagawa','Other') then raise exception 'Invalid carrier'; end if;
  if t is not null and (c is null or t !~ '^[A-Z0-9-]{4,40}$') then raise exception 'Enter a carrier and a valid tracking number'; end if;
  if t is null then c := null; end if;
  update products set carrier = c, tracking_number = t where id = _product_id returning * into p;
  return p;
end $$;

create or replace function public.update_shipment(_id uuid, _status text, _carrier text, _tracking_number text, _note text)
returns public.shipments language plpgsql security definer set search_path = public as $$
declare s shipments; c text := nullif(btrim(coalesce(_carrier,'')),'');
  t text := nullif(upper(regexp_replace(coalesce(_tracking_number,''),'\s','','g')),'');
begin
  select * into s from shipments where id = _id for update;
  if not found then raise exception 'Shipment not found'; end if;
  if not works_at_shop(s.shop_id) then raise exception 'You do not work at this shop'; end if;
  if _status not in ('preparing','shipped','in_transit','delivered','returned','problem') then raise exception 'Pick a valid status'; end if;
  if c is not null and c not in ('Japan Post','EMS','Yamato','Sagawa','Other') then raise exception 'Pick a valid carrier'; end if;
  if t is not null and (c is null or t !~ '^[A-Z0-9-]{4,40}$') then raise exception 'Enter the carrier and a valid tracking number'; end if;
  if _status in ('shipped','in_transit','delivered') and t is null then raise exception 'Add the tracking number before marking it %', replace(_status,'_',' '); end if;
  update shipments set status = _status, carrier = c, tracking_number = t,
    note = left(nullif(btrim(coalesce(_note,'')),''),300),
    shipped_at = case when _status in ('shipped','in_transit','delivered') then coalesce(shipped_at, now()) else shipped_at end,
    delivered_at = case when _status = 'delivered' then coalesce(delivered_at, now()) else null end,
    updated_by = auth.uid(), updated_at = now()
  where id = _id returning * into s;
  return s;
end $$;

alter table public.shipments drop constraint if exists shipments_carrier_check;
alter table public.shipments add constraint shipments_carrier_check check (carrier is null or carrier in ('Japan Post','EMS','Yamato','Sagawa','Other'));

-- New Sale (online orders) checks the same list inside complete_pos_sale: add EMS there in place,
-- editing the live definition so nothing else in that long function changes.
do $do$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.proname = 'complete_pos_sale' and p.pronamespace = 'public'::regnamespace
    order by p.oid desc limit 1;
  if d is not null and position('''Japan Post'',''Yamato''' in d) > 0 then
    execute replace(d, '''Japan Post'',''Yamato''', '''Japan Post'',''EMS'',''Yamato''');
  end if;
end $do$;

notify pgrst, 'reload schema';
