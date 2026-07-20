# Funded Note — Supabase Edge Functions

## Payments (Razorpay — Card only)

| Secret | Required | Notes |
|--------|----------|-------|
| `RAZORPAY_KEY_ID` | yes | Dashboard → API Keys → Key Id (`rzp_live_…` / `rzp_test_…`) |
| `RAZORPAY_KEY_SECRET` | yes | Key Secret (server only) |
| `RAZORPAY_WEBHOOK_SECRET` | recommended | Webhooks → Secret |
| `SITE_URL` | yes | e.g. `https://fundednote.in` |

```bash
supabase secrets set RAZORPAY_KEY_ID=xxx RAZORPAY_KEY_SECRET=xxx RAZORPAY_WEBHOOK_SECRET=xxx SITE_URL=https://fundednote.in

supabase functions deploy create-order
supabase functions deploy verify-payment
supabase functions deploy razorpay-webhook --no-verify-jwt
```

### Razorpay Dashboard setup

1. **API Keys** — copy Key Id + Secret into Supabase secrets  
2. **Webhooks** → Add URL:
   ```
   https://domljajbuqudirpwgdrb.supabase.co/functions/v1/razorpay-webhook
   ```
   Events: `payment.captured`, `order.paid`  
3. Checkout is **card-only** (UPI / netbanking / wallet / EMI hidden in Checkout options)

### DB migration

Run in Supabase SQL Editor:

```sql
-- see migrations/20260720_razorpay_payments.sql
```

### Endpoints

- `create-order` — Razorpay Order + pending `payments` row  
- `verify-payment` — Checkout signature verify → create user/account  
- `razorpay-webhook` — server webhook backup fulfill (JWT off)

Legacy `payu-webhook` remains in repo for old PayU traffic only — new checkout does not use PayU.

## Market data (DhanHQ)

| Secret | Required | Notes |
|--------|----------|-------|
| `DHAN_ACCESS_TOKEN` | yes (bootstrap) | From [web.dhan.co](https://web.dhan.co) → Access DhanHQ APIs. Live token auto-renews via `dhan-renew-token` cron into `app_config`. |
| `DHAN_CLIENT_ID` | yes | Your Dhan client id (e.g. from JWT `dhanClientId`) |

Also accepted aliases: `ACCESS_TOKEN`, `DHAN_TOKEN`, `CLIENT_ID`.

```bash
supabase functions deploy get-chain
supabase functions deploy get-candles
```
