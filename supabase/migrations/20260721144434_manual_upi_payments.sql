alter table public.payments
  add column if not exists provider text,
  add column if not exists buyer_name text,
  add column if not exists buyer_email text,
  add column if not exists buyer_phone text,
  add column if not exists upi_utr text;

create index if not exists payments_status_created_idx
  on public.payments (status, created_at desc);

create index if not exists payments_buyer_email_idx
  on public.payments (buyer_email)
  where buyer_email is not null;

comment on column public.payments.provider is 'razorpay | payu | manual_upi';
comment on column public.payments.upi_utr is 'Customer-submitted UPI UTR for manual review';
