CREATE OR REPLACE FUNCTION public.generate_affiliate_code(p_base text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE base text; candidate text; tries int := 0;
BEGIN
  base := upper(regexp_replace(COALESCE(p_base, 'FN'), '[^A-Z0-9]', '', 'g'));
  IF length(base) < 3 THEN base := 'FN'; END IF;
  base := left(base, 8);
  LOOP
    tries := tries + 1;
    candidate := base || lpad(floor(random() * 10000)::text, 4, '0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.affiliates WHERE lower(code) = lower(candidate));
    EXIT WHEN tries > 50;
  END LOOP;
  RETURN candidate;
END; $$;

CREATE OR REPLACE FUNCTION public.credit_affiliate_commission(p_payment_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pay record; aff record; comm_amt numeric;
BEGIN
  SELECT * INTO pay FROM payments WHERE id = p_payment_id;
  IF NOT FOUND OR pay.payment_type IS DISTINCT FROM 'challenge' THEN RETURN; END IF;
  IF pay.status NOT IN ('paid', 'paid_limit_exceeded') THEN RETURN; END IF;
  IF NULLIF(trim(COALESCE(pay.referral_code, '')), '') IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM affiliate_commissions WHERE source_payment_id = p_payment_id) THEN RETURN; END IF;
  SELECT * INTO aff FROM affiliates WHERE lower(code) = lower(trim(pay.referral_code)) AND status = 'active';
  IF NOT FOUND THEN RETURN; END IF;
  comm_amt := round(COALESCE(pay.amount, 0) * aff.commission_pct / 100.0, 2);
  IF comm_amt <= 0 THEN RETURN; END IF;
  INSERT INTO affiliate_commissions (affiliate_id, source_payment_id, buyer_user_id, challenge_level, challenge_amount, commission_pct, commission_amount, status)
  VALUES (aff.id, p_payment_id, pay.user_id, pay.level, pay.amount, aff.commission_pct, comm_amt, 'earned');
END; $$;
