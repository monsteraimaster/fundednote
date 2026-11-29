# FundedNote V2 — progress

Branch: `fundednote-v2`. Nothing here is deployed or merged; production (`main`, fundednote.in, Supabase) is untouched.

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

## Not done / needs the owner
- Migration not applied to the real Supabase project; guarded functions not redeployed. Until then production trading is still on.
- Supabase mode (real login, real tables) has not been run end to end; staging uses browser storage.
- Directory entries need checking against official sources by an admin before they show as "Checked".
- Legal pages need a lawyer's review. No compliance is claimed.
- AI provider key not set. Real payments not built.
