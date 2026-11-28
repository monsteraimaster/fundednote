-- RPC auth helpers
CREATE OR REPLACE FUNCTION public.ops_auth_gate(p_action text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  v_admin boolean := false;
  v_sub boolean := false;
  v_email text;
  sub_ok text[] := ARRAY[
    'freeze_account', 'unfreeze_account', 'fail_account', 'delete_account',
    'delete_payment', 'delete_payments_bulk'
  ];
BEGIN
  IF uid IS NULL THEN
    RETURN jsonb_build_object('error', 'Login required');
  END IF;

  SELECT COALESCE(is_admin, false), COALESCE(is_sub_admin, false)
    INTO v_admin, v_sub
  FROM public.profiles WHERE id = uid;

  SELECT lower(coalesce(email, '')) INTO v_email FROM auth.users WHERE id = uid;

  IF v_admin OR v_email IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') THEN
    IF NOT v_admin AND v_email IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') THEN
      UPDATE public.profiles SET is_admin = true WHERE id = uid;
    END IF;
    RETURN NULL;
  END IF;

  IF v_sub THEN
    IF p_action IS NOT NULL AND NOT (p_action = ANY(sub_ok)) THEN
      RETURN jsonb_build_object('error', 'Sub-admin access denied for this action');
    END IF;
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object('error', 'Ops access required');
END;
$$;

GRANT EXECUTE ON FUNCTION public.ops_auth_gate(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.ops_auth_payment()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  v_admin boolean := false;
  v_sub boolean := false;
  v_email text;
BEGIN
  IF uid IS NULL THEN
    RETURN jsonb_build_object('error', 'Login required');
  END IF;

  SELECT COALESCE(is_admin, false), COALESCE(is_sub_admin, false)
    INTO v_admin, v_sub
  FROM public.profiles WHERE id = uid;

  SELECT lower(coalesce(email, '')) INTO v_email FROM auth.users WHERE id = uid;

  IF v_admin OR v_sub OR v_email IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') THEN
    IF v_email IN ('jaidcrack3@gmail.com', 'jaidulrk4rapper@gmail.com') AND NOT v_admin THEN
      UPDATE public.profiles SET is_admin = true WHERE id = uid;
    END IF;
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object('error', 'Ops access required');
END;
$$;

GRANT EXECUTE ON FUNCTION public.ops_auth_payment() TO authenticated;
