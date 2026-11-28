-- Close (or partially close) a position and credit its P&L to the account in ONE transaction.
-- Returns the new account balance, or NULL if the position is no longer open with p_expected_lots
-- (already closed / resized by a concurrent close-position or cron-monitor run).
create or replace function public.close_position_atomic(
  p_position_id uuid,
  p_expected_lots numeric,
  p_close_lots numeric,
  p_exit_price numeric,
  p_pnl numeric,
  p_reason text
) returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account_id uuid;
  v_balance numeric;
begin
  if p_close_lots >= p_expected_lots then
    update public.positions
       set is_open = false,
           exit_price = p_exit_price,
           realized_pnl = round((coalesce(realized_pnl, 0) + p_pnl)::numeric, 2),
           exit_reason = p_reason,
           closed_at = now()
     where id = p_position_id and is_open and lots = p_expected_lots
    returning account_id into v_account_id;
  else
    update public.positions
       set lots = lots - p_close_lots,
           realized_pnl = round((coalesce(realized_pnl, 0) + p_pnl)::numeric, 2)
     where id = p_position_id and is_open and lots = p_expected_lots
    returning account_id into v_account_id;
  end if;

  if v_account_id is null then
    return null;
  end if;

  update public.accounts
     set balance = round((balance + p_pnl)::numeric, 2)
   where id = v_account_id
  returning balance::numeric into v_balance;

  return v_balance;
end;
$$;

revoke all on function public.close_position_atomic(uuid, numeric, numeric, numeric, numeric, text) from public, anon, authenticated;
grant execute on function public.close_position_atomic(uuid, numeric, numeric, numeric, numeric, text) to service_role;
