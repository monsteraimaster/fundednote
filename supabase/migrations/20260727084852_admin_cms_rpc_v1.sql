CREATE OR REPLACE FUNCTION public.admin_cms(p_action text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  v_admin boolean := false;
  v_email text;
  level_num int;
  fee_n numeric;
  size_n numeric;
  reset_n numeric;
  feat_key text;
  enabled_b boolean;
  row_json jsonb;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('error','Login required'); END IF;
  SELECT COALESCE(is_admin, false) INTO v_admin FROM profiles WHERE id = uid;
  SELECT lower(email) INTO v_email FROM auth.users WHERE id = uid;
  IF NOT v_admin AND v_email NOT IN ('jaidcrack3@gmail.com','jaidulrk4rapper@gmail.com') THEN
    RETURN jsonb_build_object('error','Admin access required');
  END IF;
  IF NOT v_admin THEN UPDATE profiles SET is_admin = true WHERE id = uid; END IF;

  IF p_action = 'cms_upsert_level' THEN
    row_json := COALESCE(p_payload->'level', p_payload->'row', p_payload);
    level_num := NULLIF(row_json->>'level','')::int;
    IF level_num IS NULL OR level_num < 1 OR level_num > 99 THEN
      RETURN jsonb_build_object('error','level must be integer 1–99');
    END IF;
    fee_n := NULLIF(row_json->>'fee','')::numeric;
    size_n := NULLIF(row_json->>'account_size','')::numeric;
    IF fee_n IS NULL OR fee_n <= 0 OR size_n IS NULL OR size_n <= 0 THEN
      RETURN jsonb_build_object('error','fee and account_size must be > 0');
    END IF;
    reset_n := COALESCE(NULLIF(row_json->>'reset_fee','')::numeric, round(fee_n / 2));
    INSERT INTO level_config AS lc (
      level, fee, account_size, reset_fee, lot_size, max_lots,
      profit_target_pct, daily_loss_pct, max_drawdown_pct, min_trading_days,
      consistency_max_day_pct, max_open_premium_pct, max_risk_per_trade_pct,
      profit_split_pct, challenge_days, is_active, title, blurb, sort_order
    ) VALUES (
      level_num, fee_n, size_n, reset_n,
      COALESCE(NULLIF(row_json->>'lot_size','')::numeric, 65),
      COALESCE(NULLIF(row_json->>'max_lots','')::int, 2),
      COALESCE(NULLIF(row_json->>'profit_target_pct','')::numeric, 8),
      COALESCE(NULLIF(row_json->>'daily_loss_pct','')::numeric, 4),
      COALESCE(NULLIF(row_json->>'max_drawdown_pct','')::numeric, 8),
      COALESCE(NULLIF(row_json->>'min_trading_days','')::int, 5),
      COALESCE(NULLIF(row_json->>'consistency_max_day_pct','')::numeric, 40),
      COALESCE(NULLIF(row_json->>'max_open_premium_pct','')::numeric, 100),
      COALESCE(NULLIF(row_json->>'max_risk_per_trade_pct','')::numeric, 2),
      COALESCE(NULLIF(row_json->>'profit_split_pct','')::numeric, 95),
      COALESCE(NULLIF(row_json->>'challenge_days','')::int, 5),
      COALESCE((row_json->>'is_active')::boolean, true),
      left(COALESCE(NULLIF(row_json->>'title',''), format('Level %s', level_num)), 80),
      NULLIF(left(COALESCE(row_json->>'blurb',''), 280), ''),
      COALESCE(NULLIF(row_json->>'sort_order','')::int, level_num)
    )
    ON CONFLICT (level) DO UPDATE SET
      fee = EXCLUDED.fee, account_size = EXCLUDED.account_size, reset_fee = EXCLUDED.reset_fee,
      lot_size = EXCLUDED.lot_size, max_lots = EXCLUDED.max_lots,
      profit_target_pct = EXCLUDED.profit_target_pct, daily_loss_pct = EXCLUDED.daily_loss_pct,
      max_drawdown_pct = EXCLUDED.max_drawdown_pct, min_trading_days = EXCLUDED.min_trading_days,
      consistency_max_day_pct = EXCLUDED.consistency_max_day_pct,
      max_open_premium_pct = EXCLUDED.max_open_premium_pct,
      max_risk_per_trade_pct = EXCLUDED.max_risk_per_trade_pct,
      profit_split_pct = EXCLUDED.profit_split_pct, challenge_days = EXCLUDED.challenge_days,
      is_active = EXCLUDED.is_active, title = EXCLUDED.title, blurb = EXCLUDED.blurb,
      sort_order = EXCLUDED.sort_order;
    RETURN jsonb_build_object('ok', true, 'message', format('Level %s saved', level_num));
  END IF;

  IF p_action = 'cms_set_level_active' THEN
    level_num := NULLIF(p_payload->>'level','')::int;
    IF level_num IS NULL THEN RETURN jsonb_build_object('error','level required'); END IF;
    enabled_b := COALESCE((p_payload->>'is_active')::boolean, true) AND p_payload->>'is_active' IS DISTINCT FROM 'false';
    UPDATE level_config SET is_active = enabled_b WHERE level = level_num;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','Level not found'); END IF;
    RETURN jsonb_build_object('ok', true, 'message',
      CASE WHEN enabled_b THEN format('Level %s live on landing', level_num)
           ELSE format('Level %s removed from landing/buy', level_num) END);
  END IF;

  IF p_action = 'cms_upsert_feature' THEN
    feat_key := trim(COALESCE(p_payload->>'key',''));
    IF feat_key !~ '^[a-z][a-z0-9_]{1,62}$' THEN
      RETURN jsonb_build_object('error','key: lowercase snake_case, 2–63 chars');
    END IF;
    enabled_b := COALESCE((p_payload->>'enabled')::boolean, true) AND p_payload->>'enabled' IS DISTINCT FROM 'false';
    INSERT INTO app_features (key, label, description, enabled, meta, updated_at)
    VALUES (
      feat_key,
      left(COALESCE(NULLIF(p_payload->>'label',''), feat_key), 120),
      NULLIF(left(COALESCE(p_payload->>'description',''), 400), ''),
      enabled_b,
      COALESCE(p_payload->'meta', '{}'::jsonb),
      now()
    )
    ON CONFLICT (key) DO UPDATE SET
      label = EXCLUDED.label, description = EXCLUDED.description,
      enabled = EXCLUDED.enabled, meta = EXCLUDED.meta, updated_at = now();
    RETURN jsonb_build_object('ok', true, 'message', format('Feature %s saved', feat_key));
  END IF;

  IF p_action = 'cms_toggle_feature' THEN
    feat_key := trim(COALESCE(p_payload->>'key',''));
    IF feat_key = '' THEN RETURN jsonb_build_object('error','key required'); END IF;
    SELECT enabled INTO enabled_b FROM app_features WHERE key = feat_key;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','Feature not found'); END IF;
    IF p_payload ? 'enabled' THEN
      enabled_b := COALESCE((p_payload->>'enabled')::boolean, true) AND p_payload->>'enabled' IS DISTINCT FROM 'false';
    ELSE
      enabled_b := NOT enabled_b;
    END IF;
    UPDATE app_features SET enabled = enabled_b, updated_at = now() WHERE key = feat_key;
    RETURN jsonb_build_object('ok', true, 'message', format('%s → %s', feat_key, CASE WHEN enabled_b THEN 'ON' ELSE 'OFF' END));
  END IF;

  IF p_action = 'cms_delete_feature' THEN
    feat_key := trim(COALESCE(p_payload->>'key',''));
    IF feat_key = '' THEN RETURN jsonb_build_object('error','key required'); END IF;
    DELETE FROM app_features WHERE key = feat_key;
    RETURN jsonb_build_object('ok', true, 'message', format('Feature %s deleted', feat_key));
  END IF;

  RETURN jsonb_build_object('error', format('Unknown CMS action: %s', p_action));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_cms(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_cms(text, jsonb) TO authenticated;
