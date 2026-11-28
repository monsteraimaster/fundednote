-- Challenge window = N NSE trading days (Mon–Fri, minus market_holidays), not N calendar days.
-- Day 1 is the purchase day only if bought before 09:15 IST on a trading day; expiry is 15:30 IST on day N.

create table if not exists public.market_holidays (
  day date primary key,
  name text
);
alter table public.market_holidays enable row level security;
drop policy if exists market_holidays_read on public.market_holidays;
create policy market_holidays_read on public.market_holidays for select using (true);

create or replace function public.challenge_expires_at(p_start timestamptz, p_days int)
returns timestamptz
language plpgsql
stable
set search_path = public
as $$
declare
  local_ts timestamp := p_start at time zone 'Asia/Kolkata';
  d date := local_ts::date;
  remaining int := greatest(1, coalesce(p_days, 5));
begin
  if local_ts::time >= time '09:15' then
    d := d + 1;
  end if;
  loop
    if extract(isodow from d) < 6 and not exists (select 1 from market_holidays h where h.day = d) then
      remaining := remaining - 1;
      exit when remaining = 0;
    end if;
    d := d + 1;
  end loop;
  return (d + time '15:30') at time zone 'Asia/Kolkata';
end;
$$;

revoke all on function public.challenge_expires_at(timestamptz, int) from public, anon;
grant execute on function public.challenge_expires_at(timestamptz, int) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_approve_manual_payment(p_payment_id uuid, p_utr text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$ DECLARE r record; uid uuid := auth.uid(); gate jsonb; v_email text; u_target uuid; active_n int := 0; bal numeric; chal_days numeric; pay_ref text; new_aid uuid; n int := 0; BEGIN SELECT * INTO r FROM payments WHERE id = p_payment_id; IF NOT FOUND THEN RETURN jsonb_build_object('error', 'Payment not found'); END IF; IF COALESCE(r.payment_type, 'challenge') = 'affiliate_signup' THEN RETURN public.admin_approve_affiliate_payment(p_payment_id, p_utr); END IF; gate := public.ops_auth_payment(); IF gate IS NOT NULL THEN RETURN gate; END IF; IF r.status IN ('paid', 'paid_limit_exceeded') THEN RETURN jsonb_build_object('ok', true, 'message', 'Already approved'); END IF; IF r.status NOT IN ('awaiting_review', 'created') THEN RETURN jsonb_build_object('error', format('Cannot approve status %s', r.status)); END IF; IF NULLIF(trim(COALESCE(r.buyer_email, '')), '') IS NULL THEN RETURN jsonb_build_object('error', 'Payment missing buyer_email'); END IF; IF NULLIF(trim(COALESCE(p_utr, '')), '') IS NOT NULL THEN UPDATE payments SET upi_utr = upper(trim(p_utr)) WHERE id = p_payment_id; r.upi_utr := upper(trim(p_utr)); END IF; v_email := lower(trim(r.buyer_email)); SELECT id INTO u_target FROM profiles WHERE lower(email) = v_email LIMIT 1; IF u_target IS NULL THEN SELECT id INTO u_target FROM auth.users WHERE lower(email) = v_email LIMIT 1; END IF; IF u_target IS NULL AND r.user_id IS NOT NULL THEN u_target := r.user_id; END IF; IF u_target IS NULL THEN RETURN jsonb_build_object('error', 'Buyer has no login yet. Ask them to Google sign-in once with this email, then Approve again.'); END IF; IF EXISTS(SELECT 1 FROM profiles WHERE id = u_target AND COALESCE(is_banned, false)) THEN RETURN jsonb_build_object('error', 'Buyer is banned'); END IF; INSERT INTO profiles (id, email, full_name) VALUES (u_target, v_email, COALESCE(NULLIF(trim(r.buyer_name), ''), 'Trader')) ON CONFLICT (id) DO UPDATE SET email = COALESCE(NULLIF(EXCLUDED.email, ''), profiles.email), full_name = COALESCE(NULLIF(profiles.full_name, ''), EXCLUDED.full_name); SELECT count(*)::int INTO active_n FROM accounts WHERE user_id = u_target AND status::text = 'active'; pay_ref := COALESCE(NULLIF(trim(COALESCE(p_utr, '')), ''), NULLIF(trim(COALESCE(r.upi_utr, '')), ''), 'manual_' || p_payment_id::text); IF active_n >= 3 THEN UPDATE payments SET status = 'paid_limit_exceeded', user_id = u_target, razorpay_payment_id = pay_ref WHERE id = p_payment_id; PERFORM public.credit_affiliate_commission(p_payment_id); RETURN jsonb_build_object('ok', true, 'message', 'Approved but active account limit (3) reached', 'status', 'limit'); END IF; SELECT account_size, COALESCE(challenge_days, 5) INTO bal, chal_days FROM level_config WHERE level = r.level; IF bal IS NULL THEN RETURN jsonb_build_object('error', format('Level %s config missing', r.level)); END IF; UPDATE payments SET status = 'paid', user_id = u_target, razorpay_payment_id = pay_ref WHERE id = p_payment_id AND status IN ('created', 'awaiting_review'); GET DIAGNOSTICS n = ROW_COUNT; IF n = 0 THEN RETURN jsonb_build_object('error', 'Payment already processed'); END IF; INSERT INTO accounts (user_id, payment_id, level, phase, status, initial_balance, balance, equity, day_start_equity, expires_at) VALUES (u_target, p_payment_id, r.level, 'challenge', 'active', bal, bal, bal, bal, public.challenge_expires_at(now(), greatest(1, floor(chal_days)::int))) RETURNING id INTO new_aid; INSERT INTO audit_log(account_id, event, detail) VALUES (new_aid, 'account_created', jsonb_build_object('level', r.level, 'size', bal, 'payment_id', p_payment_id, 'email', v_email, 'provider', 'manual_upi', 'utr', pay_ref, 'referral', r.referral_code)); PERFORM public.credit_affiliate_commission(p_payment_id); RETURN jsonb_build_object('ok', true, 'message', format('Approved · challenge account ready (#%s)', left(new_aid::text, 8)), 'status', 'paid', 'account_id', new_aid); END; $function$;

-- Open challenges get the new window if it is later than their current expiry.
update public.accounts a
set expires_at = public.challenge_expires_at(a.created_at, greatest(1, floor(coalesce(l.challenge_days, 5))::int))
from public.level_config l
where l.level = a.level
  and a.phase = 'challenge' and a.status = 'active'
  and a.expires_at > now()
  and public.challenge_expires_at(a.created_at, greatest(1, floor(coalesce(l.challenge_days, 5))::int)) > a.expires_at;
