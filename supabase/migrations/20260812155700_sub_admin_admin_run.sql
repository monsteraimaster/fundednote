CREATE OR REPLACE FUNCTION public.admin_run(p_action text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  gate jsonb;
  pos record;
  aid uuid;
  u_target uuid;
  closed int := 0;
  r record;
  day_pct numeric;
  dd_pct numeric;
  lot_sz numeric;
  bal numeric;
  exit_px numeric;
  pnl numeric;
  why text;
  del_count int := 0;
BEGIN
  gate := public.ops_auth_gate(p_action);
  IF gate IS NOT NULL THEN RETURN gate; END IF;

  IF p_action = 'freeze_account' THEN
    aid := NULLIF(p_payload->>'account_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','account_id required'); END IF;
    why := left(COALESCE(p_payload->>'reason','Frozen by admin'), 240);
    UPDATE accounts SET status = 'frozen', result_reason = why WHERE id = aid;
    INSERT INTO audit_log(account_id, event, detail) VALUES (aid, 'account_frozen', jsonb_build_object('reason', why, 'by', uid));
    RETURN jsonb_build_object('ok', true, 'message', 'Account frozen');
  END IF;

  IF p_action = 'unfreeze_account' THEN
    aid := NULLIF(p_payload->>'account_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','account_id required'); END IF;
    UPDATE accounts SET status = CASE WHEN phase = 'funded' THEN 'funded' ELSE 'active' END, result_reason = NULL WHERE id = aid AND status::text = 'frozen';
    INSERT INTO audit_log(account_id, event, detail) VALUES (aid, 'account_unfrozen', jsonb_build_object('by', uid));
    RETURN jsonb_build_object('ok', true, 'message', 'Account unfrozen');
  END IF;

  IF p_action = 'fail_account' THEN
    aid := NULLIF(p_payload->>'account_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','account_id required'); END IF;
    SELECT * INTO r FROM accounts WHERE id = aid;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','Account not found'); END IF;
    SELECT COALESCE(lot_size, 65) INTO lot_sz FROM level_config WHERE level = r.level;
    IF lot_sz IS NULL THEN lot_sz := 65; END IF;
    bal := COALESCE(r.balance, 0);
    FOR pos IN SELECT * FROM positions WHERE account_id = aid AND is_open = true LOOP
      SELECT ltp INTO exit_px FROM live_prices WHERE instrument_id = pos.instrument_id;
      exit_px := COALESCE(exit_px, pos.avg_entry);
      pnl := round(((exit_px - pos.avg_entry) * pos.lots * lot_sz)::numeric, 2);
      bal := bal + pnl;
      UPDATE positions SET is_open = false, exit_price = exit_px, realized_pnl = pnl, exit_reason = 'admin_fail', closed_at = now() WHERE id = pos.id;
      closed := closed + 1;
    END LOOP;
    why := left(COALESCE(p_payload->>'reason','Failed by admin'), 240);
    UPDATE accounts SET balance = bal, equity = bal, status = 'failed', result_reason = why WHERE id = aid;
    INSERT INTO audit_log(account_id, event, detail) VALUES (aid, 'account_failed', jsonb_build_object('reason', why, 'by', uid, 'positions_closed', closed));
    RETURN jsonb_build_object('ok', true, 'message', format('Account failed · %s position(s) closed', closed));
  END IF;

  IF p_action = 'delete_account' THEN
    aid := NULLIF(p_payload->>'account_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','account_id required'); END IF;
    IF COALESCE(p_payload->>'confirm','') <> 'DELETE' THEN RETURN jsonb_build_object('error','Type confirm: DELETE'); END IF;
    UPDATE accounts SET parent_account_id = NULL WHERE parent_account_id = aid;
    DELETE FROM appeals WHERE account_id = aid;
    DELETE FROM daily_stats WHERE account_id = aid;
    DELETE FROM flags WHERE account_id = aid;
    DELETE FROM orders WHERE account_id = aid;
    DELETE FROM positions WHERE account_id = aid;
    DELETE FROM payouts WHERE account_id = aid;
    DELETE FROM audit_log WHERE account_id = aid;
    UPDATE accounts SET payment_id = NULL WHERE id = aid;
    DELETE FROM accounts WHERE id = aid;
    RETURN jsonb_build_object('ok', true, 'message', format('Account #%s deleted', left(aid::text, 8)));
  END IF;

  IF p_action = 'delete_payment' THEN
    aid := NULLIF(p_payload->>'payment_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','payment_id required'); END IF;
    IF COALESCE(p_payload->>'confirm','') <> 'DELETE' THEN RETURN jsonb_build_object('error','Type confirm: DELETE'); END IF;
    UPDATE accounts SET payment_id = NULL WHERE payment_id = aid;
    DELETE FROM payments WHERE id = aid;
    RETURN jsonb_build_object('ok', true, 'message', 'Payment deleted');
  END IF;

  IF p_action = 'delete_payments_bulk' THEN
    IF COALESCE(p_payload->>'confirm','') <> 'DELETE' THEN RETURN jsonb_build_object('error','Type confirm: DELETE'); END IF;
    UPDATE accounts SET payment_id = NULL WHERE payment_id IN (SELECT jsonb_array_elements_text(COALESCE(p_payload->'payment_ids','[]'::jsonb))::uuid LIMIT 200);
    DELETE FROM payments WHERE id IN (SELECT jsonb_array_elements_text(COALESCE(p_payload->'payment_ids','[]'::jsonb))::uuid LIMIT 200);
    GET DIAGNOSTICS del_count = ROW_COUNT;
    RETURN jsonb_build_object('ok', true, 'message', format('%s payment(s) deleted', del_count));
  END IF;

  RETURN jsonb_build_object('error', format('Unknown or unsupported action via RPC: %s', p_action));
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_run(text, jsonb) TO authenticated;
