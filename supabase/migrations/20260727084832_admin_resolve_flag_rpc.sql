CREATE OR REPLACE FUNCTION public.admin_resolve_flag(p_flag_id uuid, p_flag_status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  v_admin boolean := false;
  v_email text;
  f record;
  flag_st text := lower(COALESCE(NULLIF(p_flag_status,''), 'cleared'));
  acc_id uuid;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('error','Login required'); END IF;
  SELECT COALESCE(is_admin, false) INTO v_admin FROM profiles WHERE id = uid;
  SELECT lower(email) INTO v_email FROM auth.users WHERE id = uid;
  IF NOT v_admin AND v_email NOT IN ('jaidcrack3@gmail.com','jaidulrk4rapper@gmail.com') THEN
    RETURN jsonb_build_object('error','Admin access required');
  END IF;
  IF NOT v_admin THEN UPDATE profiles SET is_admin = true WHERE id = uid; END IF;

  IF p_flag_id IS NULL THEN RETURN jsonb_build_object('error','flag_id required'); END IF;
  IF flag_st NOT IN ('cleared','confirmed') THEN
    RETURN jsonb_build_object('error','flag_status must be cleared or confirmed');
  END IF;

  SELECT * INTO f FROM flags WHERE id = p_flag_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','Flag not found'); END IF;
  IF f.status IS DISTINCT FROM 'open' THEN
    RETURN jsonb_build_object('error', format('Flag already %s', f.status));
  END IF;

  IF flag_st = 'confirmed' THEN
    FOR acc_id IN
      SELECT DISTINCT x::uuid
      FROM unnest(ARRAY[
        NULLIF(f.evidence->>'acc_1',''),
        NULLIF(f.evidence->>'acc_2',''),
        f.account_id::text
      ]) AS x
      WHERE x IS NOT NULL AND x ~* '^[0-9a-f-]{36}$'
    LOOP
      UPDATE accounts SET
        status = 'frozen',
        result_reason = 'Cross-account hedging confirmed — rulebook violation'
      WHERE id = acc_id;
      INSERT INTO audit_log(account_id, event, detail)
        VALUES (acc_id, 'account_frozen', jsonb_build_object('flag_id', p_flag_id, 'by', uid));
    END LOOP;
  END IF;

  UPDATE flags SET status = flag_st, resolved_at = now()
  WHERE id = p_flag_id AND status = 'open';
  IF NOT FOUND THEN RETURN jsonb_build_object('error','Flag already resolved'); END IF;

  RETURN jsonb_build_object('ok', true, 'message',
    CASE WHEN flag_st = 'confirmed' THEN 'Punished — accounts frozen' ELSE 'Flag cleared' END);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_resolve_flag(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_resolve_flag(uuid, text) TO authenticated;
