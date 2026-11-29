# FundedNote V2 — Free Public Beta: production smoke-test report

- Live URL: https://fundednote.in (app: https://fundednote.in/app)
- Deployment commit: `c1192ec` on branch `fundednote-v2` (Vercel deployment `fundednote-oezw8g2g7`)
- Run against production on 29 Nov 2026, after the deploy.
- Result: 150 of 152 checks passed; the 2 others are explained under Notes (not failures of the beta).

## Public site, links, old endpoints, anonymous access, secrets

| # | Check | Result |
|---|---|---|
| 1 | route / -> 200 | PASS |
| 2 | route /app -> 200 | PASS |
| 3 | route /legacy -> 200 | PASS |
| 4 | route /terms -> 200 | PASS |
| 5 | route /privacy -> 200 | PASS |
| 6 | route /refund -> 200 | PASS |
| 7 | route /js/v2/app.js -> 200 | PASS |
| 8 | route /css/v2.css -> 200 | PASS |
| 9 | route /terminal -> 307 | PASS |
| 10 | route /dashboard -> 307 | PASS |
| 11 | route /pricing -> 307 | PASS |
| 12 | route /portfolio -> 307 | PASS |
| 13 | route /withdrawal -> 307 | PASS |
| 14 | route /rules -> 307 | PASS |
| 15 | route /faq -> 307 | PASS |
| 16 | route /checkout -> 307 | PASS |
| 17 | route /supabase/functions/place-order/index.ts -> 404 | PASS |
| 18 | route /PROGRESS.md -> 404 | PASS |
| 19 | route /supabase/migrations/20261129000000_v2_core.sql -> 404 | PASS |
| 20 | route /tests/e2e_smoke.py -> 404 | PASS |
| 21 | route /.env -> 404 | PASS |
| 22 | route /package.json -> 404 | PASS |
| 23 | route /.git/config -> 404 | PASS |
| 24 | route /vercel.json -> 404 | PASS |
| 25 | landing: Free public beta notice | PASS |
| 26 | landing: security headers | PASS |
| 27 | landing: no trading wording | PASS |
| 28 | landing: does not advertise AI generation | PASS |
| 29 | /terms: marked Draft, not lawyer-reviewed | PASS |
| 30 | /privacy: marked Draft, not lawyer-reviewed | PASS |
| 31 | /refund: marked Draft, not lawyer-reviewed | PASS |
| 32 | link crawl: 11 links/assets on 6 public pages all resolve | PASS |
| 33 | endpoint place-order retired (410) | PASS |
| 34 | endpoint create-order retired (410) | PASS |
| 35 | endpoint create-affiliate-order retired (410) | PASS |
| 36 | endpoint submit-utr retired (410) | PASS |
| 37 | endpoint get-candles retired (410) | PASS |
| 38 | endpoint get-chain retired (410) | PASS |
| 39 | endpoint dhan-renew-token retired (410) | PASS |
| 40 | v2-generate rejects unauthenticated call | PASS |
| 41 | anon cannot read accounts | PASS |
| 42 | anon cannot read payments | PASS |
| 43 | anon cannot read payouts | PASS |
| 44 | anon cannot read orders | PASS |
| 45 | anon cannot read positions | PASS |
| 46 | anon cannot read profiles | PASS |
| 47 | anon cannot read audit_log | PASS |
| 48 | anon cannot read affiliates | PASS |
| 49 | anon cannot read affiliate_commissions | PASS |
| 50 | anon cannot read daily_stats | PASS |
| 51 | anon cannot read v2_business_profiles | PASS |
| 52 | anon cannot read v2_documents | PASS |
| 53 | anon cannot read v2_subscriptions | PASS |
| 54 | anon cannot read v2_saved_opportunities | PASS |
| 55 | anon cannot read v2_legacy_claims | PASS |
| 56 | anon cannot read v2_data_requests | PASS |
| 57 | anon cannot read v2_privacy_settings | PASS |
| 58 | anon cannot read v2_error_log | PASS |
| 59 | directory: 14 entries, all unverified | PASS |
| 60 | anon cannot mark an opportunity verified | PASS |
| 61 | anon cannot insert into payments | PASS |
| 62 | anon cannot insert into v2_subscriptions | PASS |
| 63 | secrets scan: 36 deployed files, only the public anon key present | PASS |

## Supabase auth and row level security (two throwaway users + existing customers)

| # | Check | Result |
|---|---|---|
| 1 | auth: password sign-in works for test user A | PASS |
| 2 | auth: password sign-in works for test user B | PASS |
| 3 | auth: wrong password rejected | PASS |
| 4 | auth: no session without a user token | PASS |
| 5 | RLS: A can create own document | PASS |
| 6 | RLS: B sees none of A's rows in v2_business_profiles | PASS |
| 7 | RLS: B sees none of A's rows in v2_documents | PASS |
| 8 | RLS: B sees none of A's rows in v2_subscriptions | PASS |
| 9 | RLS: B sees none of A's rows in v2_saved_opportunities | PASS |
| 10 | RLS: B sees none of A's rows in v2_privacy_settings | PASS |
| 11 | RLS: B sees none of A's rows in v2_data_requests | PASS |
| 12 | RLS: B sees none of A's rows in v2_legacy_claims | PASS |
| 13 | RLS: B cannot edit A's document | PASS |
| 14 | RLS: B cannot delete A's document | PASS |
| 15 | RLS: B cannot create rows as A | PASS |
| 16 | RLS: A's document unchanged | PASS |
| 17 | payments: a real (non-mock) subscription is rejected by the database | PASS |
| 18 | claims: user cannot create a pre-settled claim | PASS |
| 19 | claims: user cannot file a claim as someone else | PASS |
| 20 | directory: normal user cannot mark entries verified | PASS |
| 21 | admin: user cannot make themselves admin | PASS |
| 22 | legacy: new user sees 0 of 15 rows in accounts | PASS |
| 23 | legacy: new user sees 0 of 43 rows in payments | PASS |
| 24 | legacy: new user sees 0 of 1 rows in payouts | PASS |
| 25 | legacy: new user sees 0 of 462 rows in orders | PASS |
| 26 | legacy: new user sees 0 of 231 rows in positions | PASS |
| 27 | legacy: new user sees 0 of 521 rows in audit_log | PASS |
| 28 | legacy: user sees only own profile row | PASS |
| 29 | legacy: user cannot delete accounts rows | PASS |
| 30 | legacy: user cannot delete payments rows | PASS |
| 31 | legacy: user cannot delete payouts rows | PASS |
| 32 | RLS: A can create own business profile | PASS |
| 33 | RLS: B cannot read A's business profile | PASS |
| 34 | legacy: each of 8 existing non-admin customers reads only their own accounts/payments/payouts | PASS |
| 35 | legacy: every record owned by those customers is readable by its owner | PASS |

## Live browser run: desktop 1280×860 and mobile 390×800

| # | Check | Result |
|---|---|---|
| 1 | live landing: beta bar visible at top | PASS |
| 2 | live landing: paid plans shown as free in beta, no pay button | PASS |
| 3 | live landing: all 10 nav/footer links work | PASS |
| 4 | sign-in screen: beta notice, no staging admin checkbox, draft legal links | PASS |
| 5 | login: wrong password shows an error and stays signed out | PASS |
| 6 | login: correct password opens dashboard | PASS |
| 7 | app: beta notice on every screen (dashboard) | PASS |
| 8 | app: normal user has no admin link | PASS |
| 9 | app: all 10 sidebar links open a page | PASS |
| 10 | admin console not reachable by a normal user | PASS |
| 11 | profile: saved to Supabase, persists after reload | PASS |
| 12 | directory: 14 entries, every one labelled 'Not yet checked', none shown as verified | PASS |
| 13 | directory: every entry links to an https official source | PASS |
| 14 | directory: save opportunity | PASS |
| 15 | documents: no AI button; page says template, no AI model used | PASS |
| 16 | documents: business plan draft created (12 sections), script text not executed | PASS |
| 17 | export: business plan PDF downloads and is a valid PDF | PASS |
| 18 | export: business plan DOCX downloads and is a valid Word file | PASS |
| 19 | billing: says test mode, no payment, no card/UPI field | PASS |
| 20 | billing: switching plan calls no payment gateway | PASS |
| 21 | documents: pitch deck draft created (10 slides) | PASS |
| 22 | export: pitch deck PDF valid | PASS |
| 23 | export: pitch deck DOCX valid | PASS |
| 24 | templates: NDA template creates a document | PASS |
| 25 | export: template DOCX valid | PASS |
| 26 | calculators: EMI result correct | PASS |
| 27 | legacy page: loads without error, shows no one else's records, claim form present | PASS |
| 28 | privacy: data export downloads own data as JSON | PASS |
| 29 | dashboard: stats render after activity | PASS |
| 30 | logout: app locked again after sign out | PASS |
| 31 | isolation: second user sees none of the first user's documents | PASS |
| 32 | public /legacy page: explains closure, links to records | PASS |
| 33 | old /terminal URL lands on /legacy | PASS |
| 34 | mobile /: no sideways scroll, beta bar visible | PASS |
| 35 | mobile /legacy: no sideways scroll, beta bar visible | PASS |
| 36 | mobile /terms: no sideways scroll, beta bar visible | PASS |
| 37 | mobile /privacy: no sideways scroll, beta bar visible | PASS |
| 38 | mobile /refund: no sideways scroll, beta bar visible | PASS |
| 39 | mobile: login works, sidebar hidden until menu tapped | PASS |
| 40 | mobile: menu opens | PASS |
| 41 | mobile: all 10 app screens fit the screen | PASS |
| 42 | mobile: document editor fits the screen | PASS |
| 43 | mobile: PDF export works | PASS |
| 44 | no browser errors or failed requests during the whole run | PASS |

## Cleanup and standing state

| # | Check | Result |
|---|---|---|
| 1 | cleanup: test user deleted | PASS |
| 2 | cleanup: test user deleted | PASS |
| 3 | legacy records: row counts identical before and after the test | PASS |
| 4 | cleanup: no test accounts left in auth | See note |
| 5 | cleanup: no test data left in V2 tables | See note |
| 6 | subscriptions: no non-mock subscription exists | PASS |
| 7 | RLS enabled on all 30 public tables | PASS |
| 8 | delete-block triggers present on 8 legacy financial tables | PASS |
| 9 | trading cron jobs still paused | PASS |
| 10 | rollback flag LEGACY_TRADING_ENABLED not set; no AI key set | PASS |

## Notes

- **Test accounts:** both throwaway users created for this run were deleted (HTTP 200) and the user count is back to 29. One older account `test…@fundednote.in`, created 21 Jul 2026 and never signed in, exists from before this deployment. It was left alone; delete it from Supabase Auth if it is not needed.
- **V2 data present:** 1 pitch deck, 1 mock subscription and 1 data request belong to a real account (`mmja…@gmail.com`) that used the site after the deploy. Not test data, so not removed.
- **Existing customers:** checked by running each of the 8 non-admin customers' sessions inside a rolled-back database transaction: 34 own records readable, 0 records of anyone else. No customer password was used and no record was changed. The 2 admin accounts can read all records by design.
- **16 payments have no linked user** (old guest/unmatched rows). They are preserved and visible only to admins; their owners cannot see them in the app and would use the claim form.
- **Not tested:** Google sign-in and email sign-up confirmation (both need a real inbox/Google account), the admin console with the real admin account, and a positive claim submission in production (a claim row cannot be removed afterwards; the claim rules were tested by rejected attempts here and by the migration test).
- **AI drafting:** switched off. No AI button is shown; documents are template-based and labelled so. No AI key is configured.
- **Payments:** no gateway code, no card/UPI field; the database rejects any non-mock subscription.
- **Old `/admin` page** is still served for legacy record lookup and carries the old branding. It is not linked from V2.
- **Legal pages** are drafts, not reviewed by a lawyer, and say so.
- **`main` still contains the old trading site.** `fundednote-v2` is not merged; a deploy from `main` would bring the old site back (its trading buttons would still fail with 410).

## Rollback

Front end (takes about a minute; `VERCEL_TOKEN` required):

```bash
# previous V2 build, before the beta wording (commit e7022d2)
npx vercel rollback fundednote-eqhflppyu-jaidcrack3-4300s-projects.vercel.app --token "$VERCEL_TOKEN"
# last old trading site build (28 Nov)
npx vercel rollback fundednote-lcza10600-jaidcrack3-4300s-projects.vercel.app --token "$VERCEL_TOKEN"
```

The same can be done in the Vercel dashboard: Deployments → pick the build → Promote/Rollback.

Backend, only if trading itself must come back (not recommended; needs owner decision):

```bash
npx supabase secrets set LEGACY_TRADING_ENABLED=true --project-ref domljajbuqudirpwgdrb   # re-opens the 7 retired functions
```
```sql
-- resume the 6 paused jobs (ids 1,2,3 monitors; 4 daily; 5 Dhan renew; 9 watchdog)
select cron.alter_job(j, active := true) from unnest(array[1,2,3,4,5,9]) j;
```

The V2 tables and delete-block triggers are additive and can stay in place during a rollback; no legacy data was changed or removed.