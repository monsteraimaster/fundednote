-- PayU columns for challenge fee payments (replaces Razorpay / Cashfree)
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS payu_txnid text,
  ADD COLUMN IF NOT EXISTS payu_mihpayid text;

CREATE UNIQUE INDEX IF NOT EXISTS payments_payu_txnid_uidx
  ON public.payments (payu_txnid)
  WHERE payu_txnid IS NOT NULL;

COMMENT ON COLUMN public.payments.payu_txnid IS 'PayU merchant txnid (unique per checkout attempt)';
COMMENT ON COLUMN public.payments.payu_mihpayid IS 'PayU mihpayid after success';
