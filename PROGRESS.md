# FundedNote V2 — progress

Branch: `fundednote-v2`. Not merged into `main`. Live on fundednote.in since 29 Nov 2026 (owner approved), deployed from this branch.

## Free public beta (29 Nov 2026)
- Live: https://fundednote.in · deployment commit `c1192ec` (Vercel `fundednote-oezw8g2g7`).
- Beta bar on every public page, beta notice on sign-in and every app screen. AI button hidden (`CONFIG.AI_ENABLED=false`); documents labelled template-based. Plans shown as "planned · free in beta".
- Production smoke test, results, notes and rollback steps: `docs/BETA_SMOKE_REPORT.md`.
- Not merged into `main`.

## Done
| Area | Status | Where |
|---|---|---|
| Trading pages and branding removed from the user-facing app | done | old routes redirect to `/legacy` in `vercel.json` |
| Trading, paid challenges, deposits, Dhan data switched off | done (410 unless `LEGACY_TRADING_ENABLED=true`) | `supabase/functions/_shared/v2-guard.ts` + 7 functions |
| Legacy records preserved, deletes blocked | done | `supabase/migrations/20261129000000_v2_core.sql` |
| V2 schema with row level security | done, tested on a throwaway Postgres only | same migration |
| Landing page, app shell, navy/emerald design, mobile drawer | done | `index.html`, `app.html`, `css/v2.css`, `js/v2/app.js` |
| Funding directory (14 starter entries, all "Not yet checked") | done | `js/v2/data/opportunities.js`, `js/v2/views/core.js` |
| Business profile + matching with score reasons | done | `js/v2/match.js` |
| Business plan + pitch deck drafts, PDF and DOCX download | done (template generator) | `js/v2/plan.js`, `deck.js`, `export-*.js` |
| AI drafting | architecture only; needs `V2_AI_API_KEY` on the server | `supabase/functions/v2-generate` |
| Calculators (EMI, break-even, runway, unit economics, pricing) | done | `js/v2/calc.js` |
| Document templates (5 drafts) | done | `js/v2/templates.js` |
| User dashboard, admin console | done | `js/v2/views/` |
| Plans Free/Pro/Business, mock checkout only | done, no gateway code | `js/v2/plans.js` |
| Privacy export/delete, draft terms/privacy/refund | done; drafts are not legally reviewed | `terms.html`, `privacy.html`, `refund.html` |
| Past account records + claim form for existing customers | done | `legacy.html`, `js/v2/views/tools.js` |
| Security headers + CSP, error log | done | `vercel.json`, `js/v2/monitor.js` |

## Tests
- `npm test` — 15 logic tests.
- `deno test --allow-env --allow-read tests/guard_test.ts` — 3 tests for the retirement guard.
- `tests/migration_test.sh` — 23 checks: migration applies twice, legacy rows survive, deletes blocked, users cannot read each other's data, non-mock subscriptions rejected.
- `CHROME=$(which google-chrome) python3 tests/e2e_smoke.py` (with `npm run dev`) — 28 browser checks, desktop and mobile.

## Production backend (29 Nov 2026, owner approved)
- V2 migration applied: 10 `v2_` tables with row level security, delete-block triggers on 8 legacy tables. Legacy row counts identical before and after.
- 7 trading/payment/Dhan functions redeployed and answer 410; `v2-generate` deployed (no AI key).
- Cron jobs paused (not removed): `fn-monitor-a/b/c`, `fn-dhan-renew`, `fn-daily`, `fn-cron-watchdog`. Re-enable with `cron.alter_job(jobid, active := true)`.
- There were 0 open positions at shutdown.

- 14 starter schemes inserted into `v2_opportunities` as unverified.
- Supabase mode checked end to end with a throwaway user (sign in, profile, directory, document, mock plan, legacy page); the user was deleted afterwards.

## Not done / needs the owner
- `main` still holds the old trading site; a deploy from `main` would bring it back. Merge this branch before that.
- Old `/admin` page is still served for looking up legacy records; it has the old branding.
- Directory entries need checking against official sources by an admin before they show as "Checked".
- Legal pages need a lawyer's review. No compliance is claimed.
- AI provider key not set. Real payments not built.
