CREATE OR REPLACE FUNCTION public.admin_approve_affiliate_payment(p_payment_id uuid, p_utr text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); v_admin boolean := false; v_email text; r record; u_target uuid; new_code text; tier_pct numeric; aff_id uuid; meta jsonb;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('error', 'Login required'); END IF;
  SELECT COALESCE(is_admin, false) INTO v_admin FROM profiles WHERE id = uid;
  SELECT lower(email) INTO v_email FROM auth.users WHERE id = uid;
  IF NOT v_admin AND v_email NOT IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') THEN RETURN jsonb_build_object('error', 'Admin access required'); END IF;
  SELECT * INTO r FROM payments WHERE id = p_payment_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Payment not found'); END IF;
  IF COALESCE(r.payment_type, 'challenge') <> 'affiliate_signup' THEN RETURN jsonb_build_object('error', 'Not an affiliate signup payment'); END IF;
  IF r.status IN ('paid', 'paid_limit_exceeded') THEN RETURN jsonb_build_object('ok', true, 'message', 'Already approved'); END IF;
  v_email := lower(trim(r.buyer_email));
  SELECT id INTO u_target FROM profiles WHERE lower(email) = v_email LIMIT 1;
  IF u_target IS NULL THEN SELECT id INTO u_target FROM auth.users WHERE lower(email) = v_email LIMIT 1; END IF;
  IF u_target IS NULL THEN RETURN jsonb_build_object('error', 'Buyer must Google sign-in once, then approve again'); END IF;
  IF EXISTS (SELECT 1 FROM affiliates WHERE user_id = u_target AND status IN ('active', 'pending_review')) THEN RETURN jsonb_build_object('error', 'Affiliate application already exists'); END IF;
  IF NULLIF(trim(COALESCE(p_utr, '')), '') IS NOT NULL THEN UPDATE payments SET upi_utr = upper(trim(p_utr)) WHERE id = p_payment_id; END IF;
  tier_pct := COALESCE(r.affiliate_tier_pct, 10); meta := COALESCE(r.affiliate_meta, '{}'::jsonb);
  new_code := public.generate_affiliate_code(split_part(v_email, '@', 1));
  UPDATE payments SET status = 'paid', user_id = u_target, razorpay_payment_id = COALESCE(NULLIF(trim(p_utr), ''), r.upi_utr, 'manual_' || p_payment_id::text) WHERE id = p_payment_id;
  INSERT INTO affiliates (user_id, code, commission_pct, tier_id, status, signup_payment_id, payout_upi, social_handle, application_note)
  VALUES (u_target, new_code, tier_pct, NULLIF((meta->>'tier_id')::int, 0), 'pending_review', p_payment_id, NULLIF(trim(meta->>'payout_upi'), ''), NULLIF(trim(meta->>'social_handle'), ''), NULLIF(trim(meta->>'application_note'), ''))
  RETURNING id INTO aff_id;
  RETURN jsonb_build_object('ok', true, 'message', format('Affiliate payment approved · pending review (#%s)', left(aff_id::text, 8)), 'affiliate_id', aff_id, 'code', new_code);
END; $$;

CREATE OR REPLACE FUNCTION public.admin_affiliate_action(p_action text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE uid uuid := auth.uid(); v_admin boolean := false; v_email text; aff_id uuid; comm_id uuid; new_pct numeric; new_upi text;
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('error', 'Login required'); END IF;
  SELECT COALESCE(is_admin, false) INTO v_admin FROM profiles WHERE id = uid;
  SELECT lower(email) INTO v_email FROM auth.users WHERE id = uid;
  IF NOT v_admin AND v_email NOT IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') THEN RETURN jsonb_build_object('error', 'Admin access required'); END IF;
  aff_id := (p_payload->>'affiliate_id')::uuid;
  IF p_action = 'activate' THEN UPDATE affiliates SET status = 'active', approved_at = now(), approved_by = uid, updated_at = now() WHERE id = aff_id AND status = 'pending_review';
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Affiliate not found or not pending'); END IF; RETURN jsonb_build_object('ok', true, 'message', 'Affiliate activated');
  ELSIF p_action = 'reject' THEN UPDATE affiliates SET status = 'rejected', admin_note = left(COALESCE(p_payload->>'note', ''), 500), updated_at = now() WHERE id = aff_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Affiliate not found'); END IF; RETURN jsonb_build_object('ok', true, 'message', 'Affiliate rejected');
  ELSIF p_action = 'suspend' THEN UPDATE affiliates SET status = 'suspended', updated_at = now() WHERE id = aff_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Affiliate not found'); END IF; RETURN jsonb_build_object('ok', true, 'message', 'Affiliate suspended');
  ELSIF p_action = 'set_rate' THEN new_pct := (p_payload->>'commission_pct')::numeric;
    IF new_pct IS NULL OR new_pct <= 0 OR new_pct > 100 THEN RETURN jsonb_build_object('error', 'commission_pct must be 1–100'); END IF;
    UPDATE affiliates SET commission_pct = new_pct, custom_rate = true, admin_note = COALESCE(left(p_payload->>'note', 500), admin_note), updated_at = now() WHERE id = aff_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Affiliate not found'); END IF; RETURN jsonb_build_object('ok', true, 'message', format('Rate updated to %s%%', new_pct));
  ELSIF p_action = 'pay_commission' THEN comm_id := (p_payload->>'commission_id')::uuid;
    UPDATE affiliate_commissions SET status = 'paid', paid_at = now(), paid_utr = left(trim(p_payload->>'utr'), 60), admin_note = left(COALESCE(p_payload->>'note', ''), 500) WHERE id = comm_id AND status = 'earned';
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Commission not found or already paid'); END IF; RETURN jsonb_build_object('ok', true, 'message', 'Commission marked paid');
  ELSE RETURN jsonb_build_object('error', 'Unknown action'); END IF;
END; $$;

GRANT EXECUTE ON FUNCTION public.admin_approve_affiliate_payment(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_affiliate_action(text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.credit_affiliate_commission(uuid) TO authenticated;
