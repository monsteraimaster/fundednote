-- Affiliate program: tier signup, referral tracking, commissions

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS payment_type text NOT NULL DEFAULT 'challenge',
  ADD COLUMN IF NOT EXISTS referral_code text,
  ADD COLUMN IF NOT EXISTS affiliate_tier_pct numeric,
  ADD COLUMN IF NOT EXISTS affiliate_meta jsonb DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS public.affiliate_tiers (
  id serial PRIMARY KEY,
  label text NOT NULL,
  commission_pct numeric NOT NULL CHECK (commission_pct > 0 AND commission_pct <= 100),
  signup_fee numeric NOT NULL CHECK (signup_fee > 0),
  is_active boolean NOT NULL DEFAULT true,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.affiliate_tiers (label, commission_pct, signup_fee, sort_order)
SELECT * FROM (VALUES
  ('Starter Partner · 10%', 10, 999, 1),
  ('Growth Partner · 15%', 15, 1549, 2),
  ('Pro Partner · 20%', 20, 2099, 3)
) AS v(label, commission_pct, signup_fee, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM public.affiliate_tiers LIMIT 1);

CREATE TABLE IF NOT EXISTS public.affiliates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE,
  commission_pct numeric NOT NULL CHECK (commission_pct > 0 AND commission_pct <= 100),
  tier_id int REFERENCES public.affiliate_tiers(id),
  status text NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'active', 'rejected', 'suspended')),
  signup_payment_id uuid REFERENCES public.payments(id),
  payout_upi text,
  social_handle text,
  application_note text,
  admin_note text,
  custom_rate boolean NOT NULL DEFAULT false,
  approved_at timestamptz,
  approved_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id)
);

CREATE INDEX IF NOT EXISTS idx_affiliates_code ON public.affiliates (lower(code));
CREATE INDEX IF NOT EXISTS idx_affiliates_status ON public.affiliates (status);

CREATE TABLE IF NOT EXISTS public.affiliate_commissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  affiliate_id uuid NOT NULL REFERENCES public.affiliates(id) ON DELETE CASCADE,
  source_payment_id uuid NOT NULL REFERENCES public.payments(id),
  buyer_user_id uuid REFERENCES auth.users(id),
  challenge_level int,
  challenge_amount numeric NOT NULL,
  commission_pct numeric NOT NULL,
  commission_amount numeric NOT NULL,
  status text NOT NULL DEFAULT 'earned'
    CHECK (status IN ('pending', 'earned', 'paid', 'reversed')),
  paid_at timestamptz,
  paid_utr text,
  admin_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_payment_id)
);

CREATE INDEX IF NOT EXISTS idx_aff_comm_affiliate ON public.affiliate_commissions (affiliate_id, status);

INSERT INTO public.app_features (key, label, description, enabled)
VALUES ('affiliate_program_enabled', 'Affiliate program', 'Landing affiliate signup + referral commissions', true)
ON CONFLICT (key) DO NOTHING;
