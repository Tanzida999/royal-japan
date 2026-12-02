-- Supplier invoice total is required and must equal the purchase prices of the phones it is attached to.
create or replace function public.add_purchase_invoice(_shop uuid, _supplier uuid, _invoice_no text, _invoice_date date,
  _total integer, _t_number text, _file_path text, _file_name text, _product_ids uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare iid uuid; entered bigint; t text := nullif(upper(regexp_replace(coalesce(_t_number,''),'[\s-]','','g')),''); pid uuid;
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  if coalesce(array_length(_product_ids,1),0) = 0 then raise exception 'No products to attach the invoice to'; end if;
  if _file_path is null or split_part(_file_path,'/',1) <> auth.uid()::text
     or not exists(select 1 from storage.objects where bucket_id = 'invoices' and name = _file_path) then
    raise exception 'Invoice file was not uploaded. Try again';
  end if;
  if t is not null and t !~ '^T[0-9]{13}$' then raise exception 'T-number must be T followed by 13 digits'; end if;
  if _total is null or _total <= 0 then raise exception 'Enter the invoice total (the amount on the supplier invoice)'; end if;
  -- the invoice amount must equal the purchase prices entered for these phones
  select coalesce(sum(c.purchase_price), 0) into entered from product_costs c where c.product_id = any(_product_ids);
  if entered <> _total then
    raise exception 'Invoice total ¥% does not match the purchase price(s) ¥%', to_char(_total, 'FM999,999,999'), to_char(entered, 'FM999,999,999');
  end if;
  foreach pid in array _product_ids loop
    if not can_edit_product(pid) then raise exception 'You cannot attach an invoice to one of these products'; end if;
  end loop;
  insert into purchase_invoices(shop_id, supplier_id, invoice_no, invoice_date, total_amount, t_number, file_path, file_name)
  values (_shop, _supplier, left(nullif(btrim(coalesce(_invoice_no,'')),''),50), _invoice_date, _total, t, _file_path, left(_file_name,200))
  returning id into iid;
  update products set invoice_id = iid where id = any(_product_ids);
  return iid;
end $$;

