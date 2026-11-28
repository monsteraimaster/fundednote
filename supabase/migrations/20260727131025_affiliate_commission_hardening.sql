-- Affiliate commission hardening: pending credits, backfill on activate, self-referral block

CREATE OR REPLACE FUNCTION public.credit_affiliate_commission(p_payment_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  pay record;
  aff record;
  comm_amt numeric;
  comm_status text;
BEGIN
  SELECT * INTO pay FROM payments WHERE id = p_payment_id;
  IF NOT FOUND OR COALESCE(pay.payment_type, 'challenge') IS DISTINCT FROM 'challenge' THEN RETURN; END IF;
  IF pay.status NOT IN ('paid', 'paid_limit_exceeded') THEN RETURN; END IF;
  IF NULLIF(trim(COALESCE(pay.referral_code, '')), '') IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM affiliate_commissions WHERE source_payment_id = p_payment_id) THEN RETURN; END IF;

  IF pay.user_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM affiliates
    WHERE user_id = pay.user_id AND lower(code) = lower(trim(pay.referral_code))
  ) THEN RETURN; END IF;

  SELECT * INTO aff FROM affiliates
  WHERE lower(code) = lower(trim(pay.referral_code))
    AND status IN ('active', 'pending_review');
  IF NOT FOUND THEN RETURN; END IF;

  comm_amt := round(COALESCE(pay.amount, 0) * aff.commission_pct / 100.0, 2);
  IF comm_amt <= 0 THEN RETURN; END IF;

  comm_status := CASE WHEN aff.status = 'active' THEN 'earned' ELSE 'pending' END;

  INSERT INTO affiliate_commissions (
    affiliate_id, source_payment_id, buyer_user_id, challenge_level,
    challenge_amount, commission_pct, commission_amount, status
  ) VALUES (
    aff.id, p_payment_id, pay.user_id, pay.level,
    pay.amount, aff.commission_pct, comm_amt, comm_status
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_affiliate_commissions(p_affiliate_id uuid)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  aff record;
  pay record;
  n int := 0;
BEGIN
  SELECT * INTO aff FROM affiliates WHERE id = p_affiliate_id;
  IF NOT FOUND OR aff.status <> 'active' THEN RETURN 0; END IF;

  FOR pay IN
    SELECT p.id FROM payments p
    WHERE COALESCE(p.payment_type, 'challenge') = 'challenge'
      AND p.status IN ('paid', 'paid_limit_exceeded')
      AND NULLIF(trim(COALESCE(p.referral_code, '')), '') IS NOT NULL
      AND lower(trim(p.referral_code)) = lower(trim(aff.code))
      AND NOT EXISTS (SELECT 1 FROM affiliate_commissions ac WHERE ac.source_payment_id = p.id)
  LOOP
    PERFORM public.credit_affiliate_commission(pay.id);
    n := n + 1;
  END LOOP;

  UPDATE affiliate_commissions SET status = 'earned'
  WHERE affiliate_id = p_affiliate_id AND status = 'pending';

  RETURN n;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_affiliate_action(p_action text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  v_admin boolean := false;
  v_email text;
  aff_id uuid;
  comm_id uuid;
  new_pct numeric;
  new_upi text;
  synced int;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('error', 'Login required'); END IF;
  SELECT COALESCE(is_admin, false) INTO v_admin FROM profiles WHERE id = uid;
  SELECT lower(email) INTO v_email FROM auth.users WHERE id = uid;
  IF NOT v_admin AND v_email NOT IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') THEN
    RETURN jsonb_build_object('error', 'Admin access required'); END IF;

  aff_id := (p_payload->>'affiliate_id')::uuid;

  IF p_action = 'activate' THEN
    UPDATE affiliates SET status = 'active', approved_at = now(), approved_by = uid, updated_at = now()
    WHERE id = aff_id AND status = 'pending_review';
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Affiliate not found or not pending'); END IF;
    synced := public.sync_affiliate_commissions(aff_id);
    RETURN jsonb_build_object('ok', true, 'message', format('Affiliate activated — link live%s', CASE WHEN synced > 0 THEN format(' · %s commission(s) credited', synced) ELSE '' END));

  ELSIF p_action = 'reject' THEN
    UPDATE affiliates SET status = 'rejected', admin_note = left(COALESCE(p_payload->>'note', ''), 500), updated_at = now()
    WHERE id = aff_id AND status IN ('pending_review', 'active');
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Affiliate not found'); END IF;
    UPDATE affiliate_commissions SET status = 'reversed' WHERE affiliate_id = aff_id AND status IN ('pending', 'earned');
    RETURN jsonb_build_object('ok', true, 'message', 'Affiliate rejected');

  ELSIF p_action = 'suspend' THEN
    UPDATE affiliates SET status = 'suspended', updated_at = now() WHERE id = aff_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Affiliate not found'); END IF;
    RETURN jsonb_build_object('ok', true, 'message', 'Affiliate suspended');

  ELSIF p_action = 'set_rate' THEN
    new_pct := (p_payload->>'commission_pct')::numeric;
    IF new_pct IS NULL OR new_pct <= 0 OR new_pct > 100 THEN RETURN jsonb_build_object('error', 'commission_pct must be 1–100'); END IF;
    UPDATE affiliates SET commission_pct = new_pct, custom_rate = true, admin_note = COALESCE(left(p_payload->>'note', 500), admin_note), updated_at = now() WHERE id = aff_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Affiliate not found'); END IF;
    RETURN jsonb_build_object('ok', true, 'message', format('Rate updated to %s%%', new_pct));

  ELSIF p_action = 'set_upi' THEN
    new_upi := trim(p_payload->>'payout_upi');
    UPDATE affiliates SET payout_upi = new_upi, updated_at = now() WHERE id = aff_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Affiliate not found'); END IF;
    RETURN jsonb_build_object('ok', true, 'message', 'Payout UPI saved');

  ELSIF p_action = 'pay_commission' THEN
    comm_id := (p_payload->>'commission_id')::uuid;
    UPDATE affiliate_commissions SET status = 'paid', paid_at = now(), paid_utr = left(trim(p_payload->>'utr'), 60), admin_note = left(COALESCE(p_payload->>'note', ''), 500)
    WHERE id = comm_id AND status = 'earned';
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Commission not found or already paid'); END IF;
    RETURN jsonb_build_object('ok', true, 'message', 'Commission marked paid');

  ELSE
    RETURN jsonb_build_object('error', 'Unknown action');
  END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sync_affiliate_commissions(uuid) TO authenticated;
