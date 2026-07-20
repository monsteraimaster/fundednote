-- Funded Note CMS: challenges + feature flags (run in Supabase SQL Editor)

-- 1) Soft-disable / display fields on level_config
ALTER TABLE public.level_config
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS title text,
  ADD COLUMN IF NOT EXISTS blurb text,
  ADD COLUMN IF NOT EXISTS sort_order integer;

UPDATE public.level_config SET sort_order = level WHERE sort_order IS NULL;
UPDATE public.level_config SET title = 'Level ' || level::text WHERE title IS NULL OR title = '';

-- 2) Feature flags (developer toggles — landing + trader)
CREATE TABLE IF NOT EXISTS public.app_features (
  key text PRIMARY KEY,
  label text NOT NULL,
  description text,
  enabled boolean NOT NULL DEFAULT true,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.app_features (key, label, description, enabled) VALUES
  ('landing_buy_enabled', 'Landing: Buy / checkout', 'Show Start Challenge buttons + PayU checkout on landing', true),
  ('new_signups_enabled', 'New challenge purchases', 'Allow create-order to accept new challenge payments', true),
  ('trader_terminal_enabled', 'Trader terminal', 'Allow trading desk access', true),
  ('withdrawals_enabled', 'Withdrawals', 'Allow funded payout requests', true),
  ('landing_compare_enabled', 'Landing: Compare section', 'Show vs other funded firms block', true),
  ('landing_faq_enabled', 'Landing: FAQ', 'Show FAQ accordion', true),
  ('google_login_enabled', 'Google login', 'Allow Google OAuth on dashboard', true),
  ('maintenance_mode', 'Maintenance mode', 'Show maintenance banner / block trading UI', false)
ON CONFLICT (key) DO NOTHING;

-- Anon read for public site config (optional — edge function uses service role anyway)
-- GRANT SELECT ON public.app_features TO anon, authenticated;
-- GRANT SELECT ON public.level_config TO anon, authenticated;
