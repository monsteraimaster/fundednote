-- Affiliate partner withdraw requests: earned → requested → paid

ALTER TABLE public.affiliate_commissions
  DROP CONSTRAINT IF EXISTS affiliate_commissions_status_check;

ALTER TABLE public.affiliate_commissions
  ADD CONSTRAINT affiliate_commissions_status_check
  CHECK (status = ANY (ARRAY['pending'::text, 'earned'::text, 'requested'::text, 'paid'::text, 'reversed'::text]));

ALTER TABLE public.affiliate_commissions
  ADD COLUMN IF NOT EXISTS requested_at timestamptz;

CREATE OR REPLACE FUNCTION public.affiliate_request_payout()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  aff record;
  total numeric;
  n int;
  min_amt numeric := 100;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('error', 'Login required'); END IF;
  SELECT * INTO aff FROM affiliates WHERE user_id = uid;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'No affiliate account'); END IF;
  IF aff.status <> 'active' THEN RETURN jsonb_build_object('error', 'Affiliate not active yet'); END IF;
  IF NULLIF(trim(COALESCE(aff.payout_upi, '')), '') IS NULL THEN
    RETURN jsonb_build_object('error', 'Add payout UPI first — email support@fundednote.in');
  END IF;
  IF EXISTS (SELECT 1 FROM affiliate_commissions WHERE affiliate_id = aff.id AND status = 'requested') THEN
    RETURN jsonb_build_object('error', 'You already have a pending withdraw request');
  END IF;
  SELECT COALESCE(sum(commission_amount), 0), count(*)::int INTO total, n
  FROM affiliate_commissions WHERE affiliate_id = aff.id AND status = 'earned';
  IF n = 0 OR total < min_amt THEN
    RETURN jsonb_build_object('error', format('Minimum withdraw is ₹%s (available ₹%s)', min_amt, round(total, 0)));
  END IF;
  UPDATE affiliate_commissions SET status = 'requested', requested_at = now()
  WHERE affiliate_id = aff.id AND status = 'earned';
  RETURN jsonb_build_object('ok', true, 'message', format('Withdraw request submitted · ₹%s to %s', round(total, 0), aff.payout_upi), 'amount', total, 'rows', n);
END;
$$;

GRANT EXECUTE ON FUNCTION public.affiliate_request_payout() TO authenticated;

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
  n int;
  total numeric;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('error', 'Login required'); END IF;
  SELECT COALESCE(is_admin, false) INTO v_admin FROM profiles WHERE id = uid;
  SELECT lower(email) INTO v_email FROM auth.users WHERE id = uid;
  IF NOT v_admin AND v_email NOT IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') THEN
    RETURN jsonb_build_object('error', 'Admin access required');
  END IF;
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
    UPDATE affiliate_commissions SET status = 'reversed' WHERE affiliate_id = aff_id AND status IN ('pending', 'earned', 'requested');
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
    WHERE id = comm_id AND status IN ('earned', 'requested');
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Commission not found or already paid'); END IF;
    RETURN jsonb_build_object('ok', true, 'message', 'Commission marked paid');

  ELSIF p_action = 'pay_affiliate_request' THEN
    aff_id := (p_payload->>'affiliate_id')::uuid;
    IF aff_id IS NULL THEN RETURN jsonb_build_object('error', 'affiliate_id required'); END IF;
    IF NULLIF(trim(COALESCE(p_payload->>'utr', '')), '') IS NULL THEN RETURN jsonb_build_object('error', 'UTR required'); END IF;
    SELECT COALESCE(sum(commission_amount), 0), count(*)::int INTO total, n FROM affiliate_commissions WHERE affiliate_id = aff_id AND status = 'requested';
    IF n = 0 THEN RETURN jsonb_build_object('error', 'No pending withdraw request for this partner'); END IF;
    UPDATE affiliate_commissions SET status = 'paid', paid_at = now(), paid_utr = left(trim(p_payload->>'utr'), 60), admin_note = left(COALESCE(p_payload->>'note', ''), 500)
    WHERE affiliate_id = aff_id AND status = 'requested';
    RETURN jsonb_build_object('ok', true, 'message', format('Paid ₹%s (%s rows) · UTR saved', round(total, 0), n), 'amount', total);

  ELSIF p_action = 'reject_payout_request' THEN
    aff_id := (p_payload->>'affiliate_id')::uuid;
    UPDATE affiliate_commissions SET status = 'earned', requested_at = NULL, admin_note = left(COALESCE(p_payload->>'note', 'Payout request rejected'), 500)
    WHERE affiliate_id = aff_id AND status = 'requested';
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 0 THEN RETURN jsonb_build_object('error', 'No pending request'); END IF;
    RETURN jsonb_build_object('ok', true, 'message', format('Withdraw request rejected · %s row(s) back to earned', n));

  ELSE
    RETURN jsonb_build_object('error', 'Unknown action');
  END IF;
END;
$$;
