ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS admin_note text;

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
  why text := left(trim(COALESCE(p_note, '')), 200);
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('error', 'Login required'); END IF;
  SELECT COALESCE(is_admin, false) INTO v_admin FROM profiles WHERE id = uid;
  SELECT lower(email) INTO v_email FROM auth.users WHERE id = uid;
  IF NOT v_admin AND v_email NOT IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') THEN
    RETURN jsonb_build_object('error', 'Admin access required');
  END IF;
  IF NOT v_admin THEN UPDATE profiles SET is_admin = true WHERE id = uid; END IF;
  IF p_payment_id IS NULL THEN RETURN jsonb_build_object('error', 'payment_id required'); END IF;

  UPDATE payments SET
    status = 'rejected',
    admin_note = NULLIF(why, '')
  WHERE id = p_payment_id AND status IN ('created', 'awaiting_review');
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    RETURN jsonb_build_object('error', 'Payment not pending or already processed');
  END IF;
  RETURN jsonb_build_object(
    'ok', true,
    'message', 'Payment rejected' || CASE WHEN why <> '' THEN ': ' || left(why, 120) ELSE '' END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reject_payout(p_payout_id uuid, p_note text DEFAULT NULL)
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
  n int := 0;
  why text := left(COALESCE(NULLIF(trim(p_note), ''), 'Rejected'), 200);
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('error', 'Login required'); END IF;
  SELECT COALESCE(is_admin, false) INTO v_admin FROM profiles WHERE id = uid;
  SELECT lower(email) INTO v_email FROM auth.users WHERE id = uid;
  IF NOT v_admin AND v_email NOT IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') THEN
    RETURN jsonb_build_object('error', 'Admin access required');
  END IF;
  IF NOT v_admin THEN UPDATE profiles SET is_admin = true WHERE id = uid; END IF;
  IF p_payout_id IS NULL THEN RETURN jsonb_build_object('error', 'payout_id required'); END IF;

  SELECT * INTO r FROM payouts WHERE id = p_payout_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Payout not found'); END IF;
  IF r.status IS DISTINCT FROM 'requested' THEN
    RETURN jsonb_build_object('error', format('Already %s', r.status));
  END IF;

  UPDATE payouts SET status = 'rejected', admin_note = why, processed_at = now()
  WHERE id = p_payout_id AND status = 'requested';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN RETURN jsonb_build_object('error', 'Payout already processed'); END IF;

  INSERT INTO audit_log(account_id, event, detail)
    VALUES (r.account_id, 'payout_rejected', jsonb_build_object('payout_id', p_payout_id, 'note', why, 'by', uid));

  RETURN jsonb_build_object('ok', true, 'message', 'Payout rejected');
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reject_manual_payment(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_reject_payout(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_reject_manual_payment(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reject_payout(uuid, text) TO authenticated;
