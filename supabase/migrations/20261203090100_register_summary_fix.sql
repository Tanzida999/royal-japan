-- register_summary failed with 'column reference "total" is ambiguous' (variable total vs receipts.total),
-- so the cash close summary could not load. Qualify the column. Safe to run again.
do $do$ declare d text; begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.proname = 'register_summary' and p.pronamespace = 'public'::regnamespace limit 1;
  if d is not null and position('sum(receipts.total)' in d) = 0 then
    d := replace(d, 'coalesce(sum(total),0)', 'coalesce(sum(receipts.total),0)');
    execute d;
  end if;
end $do$;
