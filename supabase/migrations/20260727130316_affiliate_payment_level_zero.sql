-- Affiliate signup payments use level=0; satisfy payments_level_fkey without exposing on landing.
INSERT INTO public.level_config (
  level, account_size, fee, max_lots, profit_split_pct, reset_fee,
  is_active, title, blurb, sort_order
)
VALUES (
  0, 0, 0, 0, 0, 0,
  false,
  'Affiliate partner fee (internal)',
  'Reserved for affiliate_signup payments — not a trader challenge',
  -1
)
ON CONFLICT (level) DO UPDATE SET
  is_active = false,
  title = EXCLUDED.title,
  blurb = EXCLUDED.blurb,
  sort_order = EXCLUDED.sort_order;

COMMENT ON COLUMN public.payments.level IS 'Challenge level from level_config; 0 = affiliate signup (internal)';
