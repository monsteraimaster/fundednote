-- Dedicated RPCs for manual UPI approve/reject (edge admin-action independent)

CREATE OR REPLACE FUNCTION public.admin_reject_manual_payment(
  p_payment_id uuid,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  v_admin boolean := false;
  v_email text;
  n int := 0;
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
  IF p_payment_id IS NULL THEN
    RETURN jsonb_build_object('error', 'payment_id required');
  END IF;

  UPDATE payments SET status = 'rejected'
  WHERE id = p_payment_id AND status IN ('created', 'awaiting_review');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    RETURN jsonb_build_object('error', 'Payment not pending or already processed');
  END IF;
  RETURN jsonb_build_object(
    'ok', true,
    'message', 'Payment rejected' || CASE
      WHEN NULLIF(trim(COALESCE(p_note, '')), '') IS NOT NULL
      THEN ': ' || left(trim(p_note), 120) ELSE '' END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_approve_manual_payment(
  p_payment_id uuid,
  p_utr text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  v_admin boolean := false;
  v_email text;
  r record;
  u_target uuid;
  active_n int := 0;
  bal numeric;
  chal_days numeric;
  pay_ref text;
  new_aid uuid;
  n int := 0;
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
  IF p_payment_id IS NULL THEN
    RETURN jsonb_build_object('error', 'payment_id required');
  END IF;

  SELECT * INTO r FROM payments WHERE id = p_payment_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Payment not found');
  END IF;
  IF r.status IN ('paid', 'paid_limit_exceeded') THEN
    RETURN jsonb_build_object('ok', true, 'message', 'Already approved');
  END IF;
  IF r.status NOT IN ('awaiting_review', 'created') THEN
    RETURN jsonb_build_object('error', format('Cannot approve status %s', r.status));
  END IF;
  IF NULLIF(trim(COALESCE(r.buyer_email, '')), '') IS NULL THEN
    RETURN jsonb_build_object('error', 'Payment missing buyer_email');
  END IF;

  IF NULLIF(trim(COALESCE(p_utr, '')), '') IS NOT NULL THEN
    UPDATE payments SET upi_utr = upper(trim(p_utr)) WHERE id = p_payment_id;
    r.upi_utr := upper(trim(p_utr));
  END IF;

  v_email := lower(trim(r.buyer_email));

  SELECT id INTO u_target FROM profiles WHERE lower(email) = v_email LIMIT 1;
  IF u_target IS NULL THEN
    SELECT id INTO u_target FROM auth.users WHERE lower(email) = v_email LIMIT 1;
  END IF;
  IF u_target IS NULL AND r.user_id IS NOT NULL THEN
    u_target := r.user_id;
  END IF;
  IF u_target IS NULL THEN
    RETURN jsonb_build_object(
      'error',
      'Buyer has no login yet. Ask them to Google sign-in once with this email, then Approve again.'
    );
  END IF;

  IF EXISTS(SELECT 1 FROM profiles WHERE id = u_target AND COALESCE(is_banned, false)) THEN
    RETURN jsonb_build_object('error', 'Buyer is banned');
  END IF;

  INSERT INTO profiles (id, email, full_name)
  VALUES (u_target, v_email, COALESCE(NULLIF(trim(r.buyer_name), ''), 'Trader'))
  ON CONFLICT (id) DO UPDATE SET
    email = COALESCE(NULLIF(EXCLUDED.email, ''), profiles.email),
    full_name = COALESCE(NULLIF(profiles.full_name, ''), EXCLUDED.full_name);

  SELECT count(*)::int INTO active_n FROM accounts
  WHERE user_id = u_target AND status::text = 'active';

  pay_ref := COALESCE(
    NULLIF(trim(COALESCE(p_utr, '')), ''),
    NULLIF(trim(COALESCE(r.upi_utr, '')), ''),
    'manual_' || p_payment_id::text
  );

  IF active_n >= 3 THEN
    UPDATE payments SET
      status = 'paid_limit_exceeded',
      user_id = u_target,
      razorpay_payment_id = pay_ref
    WHERE id = p_payment_id;
    RETURN jsonb_build_object(
      'ok', true,
      'message', 'Approved but active account limit (3) reached',
      'status', 'limit'
    );
  END IF;

  SELECT account_size, COALESCE(challenge_days, 5) INTO bal, chal_days
  FROM level_config WHERE level = r.level;
  IF bal IS NULL THEN
    RETURN jsonb_build_object('error', format('Level %s config missing', r.level));
  END IF;

  UPDATE payments SET
    status = 'paid',
    user_id = u_target,
    razorpay_payment_id = pay_ref
  WHERE id = p_payment_id AND status IN ('created', 'awaiting_review');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    RETURN jsonb_build_object('error', 'Payment already processed');
  END IF;

  INSERT INTO accounts (
    user_id, payment_id, level, phase, status,
    initial_balance, balance, equity, day_start_equity, expires_at
  ) VALUES (
    u_target, p_payment_id, r.level, 'challenge', 'active',
    bal, bal, bal, bal,
    now() + make_interval(days => greatest(1, floor(chal_days)::int))
  ) RETURNING id INTO new_aid;

  INSERT INTO audit_log(account_id, event, detail) VALUES (
    new_aid,
    'account_created',
    jsonb_build_object(
      'level', r.level,
      'size', bal,
      'payment_id', p_payment_id,
      'email', v_email,
      'provider', 'manual_upi',
      'utr', pay_ref,
      'by', uid
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'message', format('Approved · challenge account ready (#%s)', left(new_aid::text, 8)),
    'status', 'paid',
    'account_id', new_aid
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reject_manual_payment(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_approve_manual_payment(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_reject_manual_payment(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_approve_manual_payment(uuid, text) TO authenticated;
