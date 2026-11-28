-- Atomic balance credit/debit so close-position and cron-monitor can't overwrite each other's P&L.
create or replace function public.add_account_balance(p_account_id uuid, p_delta numeric)
returns numeric
language sql
security definer
set search_path = public
as $$
  update public.accounts
     set balance = round((balance + p_delta)::numeric, 2)
   where id = p_account_id
  returning balance::numeric;
$$;

revoke all on function public.add_account_balance(uuid, numeric) from public, anon, authenticated;
grant execute on function public.add_account_balance(uuid, numeric) to service_role;
