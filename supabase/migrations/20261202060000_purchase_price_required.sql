-- Purchase price is required: a phone cannot be entered with cost ¥0 (it makes profit wrong).
-- Every way of adding stock writes product_costs, so the check sits there. Existing ¥0 rows are not touched;
-- the owner can still correct a cost later with set_product_cost. Safe to run again.
create or replace function public.require_purchase_price()
returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(new.purchase_price, 0) <= 0 then
    raise exception 'Enter the purchase price (what the shop paid) — it is required';
  end if;
  return new;
end $$;
drop trigger if exists require_purchase_price on public.product_costs;
create trigger require_purchase_price before insert on public.product_costs
  for each row execute function public.require_purchase_price();
