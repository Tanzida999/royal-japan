-- 1) Discounts for everyone: staff may give discounts up to 100% (owner can still lower it in POS Settings).
-- 2) RAM on receipts: each phone line on a new receipt gets the phone's RAM (from products.specs.ram).
-- Safe to run again.
alter table public.pos_settings alter column staff_discount_percent set default 100;
insert into public.pos_settings (shop_id, staff_discount_percent)
select s.id, 100 from public.shops s
on conflict (shop_id) do update set staff_discount_percent = 100, updated_at = now();

create or replace function public.receipt_add_specs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if jsonb_typeof(new.items) = 'array' then
    new.items := (
      select coalesce(jsonb_agg(
        case when i ? 'product_id' and coalesce(i->>'product_id', '') <> '' and coalesce(p.specs->>'ram', '') <> ''
             then i || jsonb_build_object('ram', p.specs->>'ram') else i end
        order by n), '[]'::jsonb)
      from jsonb_array_elements(new.items) with ordinality as x(i, n)
      left join products p on p.id = nullif(x.i->>'product_id', '')::uuid
    );
  end if;
  return new;
end $$;
drop trigger if exists receipt_add_specs on public.receipts;
create trigger receipt_add_specs before insert on public.receipts for each row execute function public.receipt_add_specs();

notify pgrst, 'reload schema';
