ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS daily_loss_pct numeric,
  ADD COLUMN IF NOT EXISTS max_drawdown_pct numeric;

COMMENT ON COLUMN public.accounts.daily_loss_pct IS 'Optional per-account override; NULL = use level_config';
COMMENT ON COLUMN public.accounts.max_drawdown_pct IS 'Optional per-account override; NULL = use level_config';
