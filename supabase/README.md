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

## Automation & alerts (owner-free monitoring)

Everything runs on Supabase pg_cron. The watchdog only **alerts** and re-runs idempotent Razorpay fulfilment; it never moves money. Payout approval, UPI payment approval and refunds stay manual.

| Job | Schedule (IST) | Does |
|-----|----------------|------|
| `fn-monitor-a/b/c` → `cron-monitor` | every min, Mon–Fri 09:15–15:35 | SL / target / breach / 15:20 square-off, heartbeat |
| `fn-daily` → `cron-daily` | 08:50 Mon–Fri | daily reset, expiry pass/fail |
| `fn-dhan-renew` → `dhan-renew-token` | 07:30 and 19:30 | Dhan token renew |
| `fn-cron-watchdog` → `cron-watchdog` | every 15 min | email alerts + recover paid Razorpay orders with no account |
| `fn-daily-digest` → `cron-watchdog` (digest) | 20:00 daily | daily summary email |
| `fn-cron-cleanup` | 05:30 daily | trims cron / pg_net history |

Watchdog alerts: UPI payments waiting for approval, paid-but-no-account, `cron-monitor` stopped, live prices stale, Dhan token expiring, open positions on failed/passed accounts, pending payouts, refunds due, open risk flags. The same issue is re-emailed at most every `ALERT_REPEAT_HOURS` (default 6), and only after an email actually went out.

Emails go to `ALERT_EMAIL` (comma-separated) or, if unset, `ADMIN_EMAILS`, via the existing `RESEND_API_KEY`.

Deploy: `supabase functions deploy cron-watchdog --no-verify-jwt`, then apply `migrations/20261128000100_automation_schedules.sql` (creates `alert_state`, Vault values, and the 3 new jobs). Check with `select jobname, schedule, active from cron.job;`.

Site uptime: `.github/workflows/uptime.yml` probes the site and API every 30 min and opens a GitHub issue labelled `uptime` when down (GitHub emails you), closing it when back up.
