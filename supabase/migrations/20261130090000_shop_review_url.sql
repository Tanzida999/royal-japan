-- Google review link per shop: printed as a QR code on receipts ("Please leave us a Google review").
-- New receipts copy it automatically (the receipt stores a copy of the shop row). Safe to run again.
alter table public.shops add column if not exists review_url text;
alter table public.shops drop constraint if exists shops_review_url_check;
alter table public.shops add constraint shops_review_url_check check (review_url is null or review_url ~ '^https://[^\s]{5,300}$');

create or replace function public.set_shop_review_url(_shop_id uuid, _url text)
returns text language plpgsql security definer set search_path = public as $$
declare u text := nullif(btrim(coalesce(_url, '')), '');
begin
  if not has_role(auth.uid(), 'owner') then raise exception 'Only the owner can change this'; end if;
  if u is not null and u !~ '^https://[^\s]{5,300}$' then raise exception 'Paste a full link starting with https://'; end if;
  update shops set review_url = u where id = _shop_id;
  if not found then raise exception 'Shop not found'; end if;
  perform log_app_event('shop_review_url', 'shops', _shop_id::text, jsonb_build_object('review_url', u, 'shop_id', _shop_id));
  return u;
end $$;
revoke all on function public.set_shop_review_url(uuid, text) from public, anon;
grant execute on function public.set_shop_review_url(uuid, text) to authenticated;
notify pgrst, 'reload schema';
