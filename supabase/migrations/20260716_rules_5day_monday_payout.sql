-- Challenge window: 30 → 5 calendar days
-- Payout: Monday-only is enforced in request-payout edge function (no DB column)

UPDATE public.level_config
SET challenge_days = 5
WHERE challenge_days IS DISTINCT FROM 5;

-- Active challenges: align expiry to 5 days from start (new rule)
UPDATE public.accounts
SET expires_at = created_at + interval '5 days'
WHERE phase = 'challenge'
  AND status = 'active'
  AND expires_at IS NOT NULL;
