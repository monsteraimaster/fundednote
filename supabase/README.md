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

Everything runs on Supabase pg_cron. The watchdog only **alerts** and re-runs idempotent payment fulfilment — it never moves money. Payout approval and refunds stay manual.

| Job | Schedule (IST) | Does |
|-----|----------------|------|
| `cron-monitor` | every min, Mon–Fri 08:30–16:29 | SL / target / breach / 15:20 square-off |
| `cron-daily` | 08:50 Mon–Fri | daily reset, expiry pass/fail |
| `dhan-renew-token` | every 12h | Dhan token renew |
| `cron-watchdog` | every 15 min | email alerts + auto-create accounts for paid orders that were missed |
| `cron-watchdog` (digest) | 20:00 daily | daily summary email |

Watchdog alerts: paid-but-no-account, live prices stale in market hours, Dhan token expiring, open positions on failed/passed accounts, pending payouts, refunds due, open risk flags. Same issue is re-emailed at most every `ALERT_REPEAT_HOURS` (default 6).

Setup (once):

```bash
# 1. Resend (https://resend.com → API Keys). Without a verified domain, Resend only delivers to your own Resend account email.
supabase secrets set RESEND_API_KEY=re_xxx ALERT_EMAIL=you@example.com
# optional after verifying a domain in Resend:
# supabase secrets set ALERT_FROM="Funded Note Alerts <alerts@fundednote.in>"

supabase functions deploy cron-watchdog --no-verify-jwt
```

```sql
-- 2. SQL Editor: Vault values used by the schedules
select vault.create_secret('https://domljajbuqudirpwgdrb.supabase.co', 'project_url');
select vault.create_secret('<same value as CRON_SECRET>', 'cron_secret');
-- 3. then run migrations/20261128_automation_schedules.sql
-- check: select jobname, schedule, active from cron.job;
```

Site uptime: `.github/workflows/uptime.yml` probes the site and API every 30 min and opens a GitHub issue labelled `uptime` when down (GitHub emails you), closing it when back up. GitHub pauses scheduled workflows after 60 days without repo activity — re-enable from the Actions tab if that happens.
