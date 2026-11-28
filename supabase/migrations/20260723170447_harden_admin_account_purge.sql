CREATE OR REPLACE FUNCTION public.admin_purge_account(p_account_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'account_id required';
  END IF;

  -- Detach children first
  UPDATE accounts SET parent_account_id = NULL WHERE parent_account_id = p_account_id;

  DELETE FROM appeals WHERE account_id = p_account_id;
  DELETE FROM daily_stats WHERE account_id = p_account_id;
  DELETE FROM flags WHERE account_id = p_account_id;
  DELETE FROM orders WHERE account_id = p_account_id;
  DELETE FROM positions WHERE account_id = p_account_id;
  DELETE FROM payouts WHERE account_id = p_account_id;
  DELETE FROM audit_log WHERE account_id = p_account_id;

  UPDATE accounts SET payment_id = NULL WHERE id = p_account_id;
  DELETE FROM accounts WHERE id = p_account_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account % not found or already deleted', p_account_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_purge_account(uuid) FROM PUBLIC;
-- Only callable from admin_run (same owner) — do not grant to authenticated

CREATE OR REPLACE FUNCTION public.admin_run(p_action text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  v_admin boolean := false;
  v_email text;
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
  IF uid IS NULL THEN
    RETURN jsonb_build_object('error', 'Login required');
  END IF;

  SELECT COALESCE(is_admin, false) INTO v_admin FROM profiles WHERE id = uid;
  SELECT lower(email) INTO v_email FROM auth.users WHERE id = uid;
  IF NOT v_admin AND v_email NOT IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') THEN
    RETURN jsonb_build_object('error', 'Admin access required');
  END IF;
  IF NOT v_admin THEN
    UPDATE profiles SET is_admin = true WHERE id = uid;
  END IF;

  IF p_action = 'freeze_account' THEN
    aid := NULLIF(p_payload->>'account_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','account_id required'); END IF;
    why := left(COALESCE(p_payload->>'reason','Frozen by admin'), 240);
    UPDATE accounts SET status = 'frozen', result_reason = why WHERE id = aid;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','Account not found'); END IF;
    INSERT INTO audit_log(account_id, event, detail) VALUES (aid, 'account_frozen', jsonb_build_object('reason', why, 'by', uid));
    RETURN jsonb_build_object('ok', true, 'message', 'Account frozen');
  END IF;

  IF p_action = 'unfreeze_account' THEN
    aid := NULLIF(p_payload->>'account_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','account_id required'); END IF;
    UPDATE accounts SET
      status = CASE WHEN phase = 'funded' THEN 'funded' ELSE 'active' END,
      result_reason = NULL
    WHERE id = aid AND status::text = 'frozen';
    IF NOT FOUND THEN RETURN jsonb_build_object('error','Account not found or not frozen'); END IF;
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
      UPDATE positions SET is_open = false, exit_price = exit_px, realized_pnl = pnl,
        exit_reason = 'admin_fail', closed_at = now() WHERE id = pos.id;
      closed := closed + 1;
    END LOOP;
    why := left(COALESCE(p_payload->>'reason','Failed by admin'), 240);
    UPDATE accounts SET balance = bal, equity = bal, status = 'failed', result_reason = why WHERE id = aid;
    INSERT INTO audit_log(account_id, event, detail)
      VALUES (aid, 'account_failed', jsonb_build_object('reason', why, 'by', uid, 'positions_closed', closed));
    RETURN jsonb_build_object('ok', true, 'message', format('Account failed · %s position(s) closed', closed));
  END IF;

  IF p_action = 'promote_to_funded' THEN
    aid := NULLIF(p_payload->>'account_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','account_id required'); END IF;
    SELECT * INTO r FROM accounts WHERE id = aid;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','Account not found'); END IF;
    IF r.phase::text = 'funded' AND r.status::text IN ('funded','active') THEN
      RETURN jsonb_build_object('ok', true, 'message', 'Already funded');
    END IF;
    IF r.status::text IN ('failed','disqualified','banned','expired') THEN
      RETURN jsonb_build_object('error','Cannot promote a failed/banned account');
    END IF;
    SELECT COALESCE(lot_size, 65) INTO lot_sz FROM level_config WHERE level = r.level;
    IF lot_sz IS NULL THEN lot_sz := 65; END IF;
    bal := COALESCE(r.balance, 0);
    closed := 0;
    FOR pos IN SELECT * FROM positions WHERE account_id = aid AND is_open = true LOOP
      SELECT ltp INTO exit_px FROM live_prices WHERE instrument_id = pos.instrument_id;
      exit_px := COALESCE(exit_px, pos.avg_entry);
      pnl := round(((exit_px - pos.avg_entry) * pos.lots * lot_sz)::numeric, 2);
      bal := bal + pnl;
      UPDATE positions SET is_open = false, exit_price = exit_px, realized_pnl = pnl,
        exit_reason = 'admin_promote', closed_at = now() WHERE id = pos.id;
      closed := closed + 1;
    END LOOP;
    why := left(COALESCE(p_payload->>'reason','Promoted to funded by admin'), 240);
    UPDATE accounts SET balance = bal, equity = bal, phase = 'funded', status = 'funded',
      result_reason = why, day_start_equity = bal WHERE id = aid;
    INSERT INTO audit_log(account_id, event, detail)
      VALUES (aid, 'admin_promote_funded', jsonb_build_object('by', uid, 'reason', why, 'positions_closed', closed));
    RETURN jsonb_build_object('ok', true, 'message', format('Promoted to Funded · %s position(s) closed', closed));
  END IF;

  IF p_action = 'set_account_limits' THEN
    aid := NULLIF(p_payload->>'account_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','account_id required'); END IF;
    IF COALESCE((p_payload->>'clear_overrides')::boolean, false)
       OR p_payload->>'clear_overrides' = 'true' THEN
      UPDATE accounts SET daily_loss_pct = NULL, max_drawdown_pct = NULL WHERE id = aid;
      RETURN jsonb_build_object('ok', true, 'message', 'Loss limits updated',
        'limits', jsonb_build_object('daily_loss_pct', null, 'max_drawdown_pct', null));
    END IF;
    day_pct := NULLIF(p_payload->>'daily_loss_pct','')::numeric;
    dd_pct := NULLIF(p_payload->>'max_drawdown_pct','')::numeric;
    IF day_pct IS NOT NULL AND (day_pct < 0.5 OR day_pct > 50) THEN
      RETURN jsonb_build_object('error','daily_loss_pct must be 0.5–50');
    END IF;
    IF dd_pct IS NOT NULL AND (dd_pct < 0.5 OR dd_pct > 50) THEN
      RETURN jsonb_build_object('error','max_drawdown_pct must be 0.5–50');
    END IF;
    UPDATE accounts SET
      daily_loss_pct = COALESCE(day_pct, daily_loss_pct),
      max_drawdown_pct = COALESCE(dd_pct, max_drawdown_pct)
    WHERE id = aid;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','Account not found'); END IF;
    RETURN jsonb_build_object('ok', true, 'message', 'Loss limits updated');
  END IF;

  IF p_action = 'set_payout_hold' THEN
    u_target := NULLIF(p_payload->>'user_id','')::uuid;
    IF u_target IS NULL THEN RETURN jsonb_build_object('error','user_id required'); END IF;
    IF EXISTS(SELECT 1 FROM profiles WHERE id = u_target AND is_admin) THEN
      RETURN jsonb_build_object('error','Cannot hold payouts on an admin');
    END IF;
    IF COALESCE((p_payload->>'locked')::boolean, true) AND p_payload->>'locked' IS DISTINCT FROM 'false' THEN
      UPDATE profiles SET payout_locked = true WHERE id = u_target;
      UPDATE payouts SET status = 'rejected',
        admin_note = left(COALESCE(p_payload->>'reason','Payout hold by admin'), 200),
        processed_at = now()
      WHERE user_id = u_target AND status = 'requested';
      RETURN jsonb_build_object('ok', true, 'message', 'Payouts ON HOLD');
    ELSE
      UPDATE profiles SET payout_locked = false WHERE id = u_target;
      RETURN jsonb_build_object('ok', true, 'message', 'Payout hold removed');
    END IF;
  END IF;

  IF p_action = 'delete_account' THEN
    aid := NULLIF(p_payload->>'account_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','account_id required'); END IF;
    IF COALESCE(p_payload->>'confirm','') <> 'DELETE' THEN
      RETURN jsonb_build_object('error','Type confirm: DELETE');
    END IF;
    IF NOT EXISTS(SELECT 1 FROM accounts WHERE id = aid) THEN
      RETURN jsonb_build_object('error','Account not found (already deleted?)');
    END IF;
    BEGIN
      PERFORM public.admin_purge_account(aid);
    EXCEPTION WHEN OTHERS THEN
      RETURN jsonb_build_object('error', format('Delete failed: %s', SQLERRM));
    END;
    IF EXISTS(SELECT 1 FROM accounts WHERE id = aid) THEN
      RETURN jsonb_build_object('error','Delete failed — account still present');
    END IF;
    RETURN jsonb_build_object('ok', true, 'message', format('Account #%s deleted', left(aid::text, 8)));
  END IF;

  IF p_action = 'delete_payment' THEN
    aid := NULLIF(p_payload->>'payment_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','payment_id required'); END IF;
    IF COALESCE(p_payload->>'confirm','') <> 'DELETE' THEN
      RETURN jsonb_build_object('error','Type confirm: DELETE');
    END IF;
    UPDATE accounts SET payment_id = NULL WHERE payment_id = aid;
    DELETE FROM payments WHERE id = aid;
    GET DIAGNOSTICS del_count = ROW_COUNT;
    IF del_count = 0 THEN RETURN jsonb_build_object('error','Payment not found'); END IF;
    RETURN jsonb_build_object('ok', true, 'message', 'Payment deleted');
  END IF;

  IF p_action = 'delete_payments_bulk' THEN
    IF COALESCE(p_payload->>'confirm','') <> 'DELETE' THEN
      RETURN jsonb_build_object('error','Type confirm: DELETE');
    END IF;
    UPDATE accounts SET payment_id = NULL
    WHERE payment_id IN (
      SELECT jsonb_array_elements_text(COALESCE(p_payload->'payment_ids','[]'::jsonb))::uuid LIMIT 200
    );
    DELETE FROM payments
    WHERE id IN (
      SELECT jsonb_array_elements_text(COALESCE(p_payload->'payment_ids','[]'::jsonb))::uuid LIMIT 200
    );
    GET DIAGNOSTICS del_count = ROW_COUNT;
    RETURN jsonb_build_object('ok', true, 'message', format('%s payment(s) deleted', del_count));
  END IF;

  IF p_action = 'delete_trader' THEN
    u_target := NULLIF(p_payload->>'user_id','')::uuid;
    IF u_target IS NULL THEN RETURN jsonb_build_object('error','user_id required'); END IF;
    IF COALESCE(p_payload->>'confirm','') <> 'DELETE' THEN
      RETURN jsonb_build_object('error','Type confirm: DELETE');
    END IF;
    IF u_target = uid THEN
      RETURN jsonb_build_object('error','Cannot delete your own admin account');
    END IF;
    IF EXISTS(SELECT 1 FROM profiles WHERE id = u_target AND is_admin) THEN
      RETURN jsonb_build_object('error','Cannot delete an admin user');
    END IF;
    closed := 0;
    FOR r IN SELECT id FROM accounts WHERE user_id = u_target LOOP
      BEGIN
        PERFORM public.admin_purge_account(r.id);
        closed := closed + 1;
      EXCEPTION WHEN OTHERS THEN
        RETURN jsonb_build_object('error', format('Failed deleting account %s: %s', left(r.id::text,8), SQLERRM));
      END;
    END LOOP;
    DELETE FROM payouts WHERE user_id = u_target;
    DELETE FROM payments WHERE user_id = u_target;
    DELETE FROM flags WHERE user_id = u_target;
    DELETE FROM appeals WHERE user_id = u_target;
    DELETE FROM profiles WHERE id = u_target;
    RETURN jsonb_build_object('ok', true, 'message', format('Trader deleted · %s account(s) removed', closed));
  END IF;

  IF p_action = 'approve_payout' THEN
    aid := NULLIF(p_payload->>'payout_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','payout_id required'); END IF;
    IF NULLIF(trim(COALESCE(p_payload->>'utr','')),'') IS NULL THEN
      RETURN jsonb_build_object('error','UTR required');
    END IF;
    SELECT * INTO r FROM payouts WHERE id = aid;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','Payout not found'); END IF;
    IF r.status <> 'requested' THEN
      RETURN jsonb_build_object('error', format('Already %s', r.status));
    END IF;
    UPDATE payouts SET status = 'paid', utr = trim(p_payload->>'utr'),
      admin_note = p_payload->>'note', processed_at = now()
    WHERE id = aid AND status = 'requested';
    UPDATE accounts SET balance = initial_balance, equity = initial_balance,
      day_start_equity = initial_balance, best_day_profit = 0
    WHERE id = r.account_id;
    INSERT INTO audit_log(account_id, event, detail)
      VALUES (r.account_id, 'payout_paid', jsonb_build_object('payout_id', aid, 'by', uid));
    RETURN jsonb_build_object('ok', true, 'message', 'Payout marked paid + account reset');
  END IF;

  IF p_action = 'reject_payout' THEN
    aid := NULLIF(p_payload->>'payout_id','')::uuid;
    UPDATE payouts SET status = 'rejected',
      admin_note = COALESCE(p_payload->>'note','Rejected'), processed_at = now()
    WHERE id = aid AND status = 'requested';
    RETURN jsonb_build_object('ok', true, 'message', 'Payout rejected');
  END IF;

  IF p_action = 'resolve_flag' THEN
    aid := NULLIF(p_payload->>'flag_id','')::uuid;
    IF aid IS NULL THEN RETURN jsonb_build_object('error','flag_id required'); END IF;
    UPDATE flags SET status = COALESCE(NULLIF(p_payload->>'flag_status',''), 'resolved')
    WHERE id = aid;
    RETURN jsonb_build_object('ok', true, 'message', 'Flag updated');
  END IF;

  RETURN jsonb_build_object('error', format('Unknown or unsupported action via RPC: %s', p_action));
END;
$$;
