# Security remediation report: profile privilege escalation

Date: 29 Nov 2026 · Scope: production Supabase database only. No merge, no website deploy, no trading or payment change.

## 1. What was wrong

| # | Finding | Severity | State |
|---|---|---|---|
| 1 | Any customer with a `profiles` row could set `is_admin`, `is_sub_admin`, `is_banned`, `payout_locked` on their own row. The update policy only checked row ownership. Becoming admin exposed every customer's PAN, phone, UPI, payments and payouts, and unlocked the admin RPCs. | Critical | Fixed |
| 2 | `anon` and `authenticated` held INSERT, UPDATE, DELETE, TRUNCATE on `profiles` (only RLS stood in the way). | High | Fixed |
| 3 | `admin_purge_account` (deletes an account and its orders, positions, payouts, audit rows) had no authorization check and was executable by anyone, including without login. Since the V2 delete-block triggers (29 Nov) the deletes fail, but before that it was open. | Critical | Fixed |
| 4 | `credit_affiliate_commission` and `sync_affiliate_commissions` had no authorization check and were executable by anyone. | High | Fixed |
| 5 | All `admin_*` and `ops_auth_*` RPCs were executable without login. Each has an internal gate, so this was not exploitable on its own. | Low | Hardened |

The hole predates V2. It came from the original trading schema.

## 2. Backup and rollback checkpoint (taken before any change)

- Database schema `backup_20261129_sec`: full copies of 23 tables (profiles, accounts, payments, payouts, orders, positions, audit_log, daily_stats, affiliates, affiliate_commissions, affiliate_tiers, appeals, flags, app_config, app_features, level_config and 7 V2 tables). Row counts and content hashes verified equal to live. The schema is not exposed through the API and all access is revoked from `anon`/`authenticated`.
- Off-database copy of the same tables plus the previous policies, grants, function privileges and all function definitions, on the build machine (not in git, because it contains customer data).
- Code checkpoint: commit `55443c7` on `fundednote-v2`.

### Rollback (restores the previous, vulnerable state; not recommended)

```sql
begin;
drop trigger if exists v2_profiles_privilege_guard on public.profiles;
drop function if exists public.v2_guard_profile_privileges();
drop policy if exists "update own profile" on public.profiles;
create policy "update own profile" on public.profiles for update using (id = auth.uid());
grant all on public.profiles to anon, authenticated;
grant execute on all functions in schema public to anon, authenticated;
commit;
```

No customer row was changed by the fix, so there is no data to roll back.

## 3. The fix (`supabase/migrations/20261129010000_profiles_privilege_guard.sql`)

1. Column privileges: `authenticated` may update only `full_name`, `phone`, `pan`, `upi_id` on `profiles`. INSERT, DELETE, TRUNCATE, REFERENCES, TRIGGER are revoked from `anon` and `authenticated`. `anon` keeps SELECT only (RLS returns no rows).
2. Trigger `v2_profiles_privilege_guard` (second layer): any direct API call that changes `is_admin`, `is_sub_admin`, `is_banned`, `payout_locked`, `email`, `id` or `created_at` is rejected, for inserts and updates. This also applies to admins: role changes cannot be made through the public API at all.
3. Update policy now has `WITH CHECK (id = auth.uid())` and applies to `authenticated` only.
4. `admin_purge_account`, `credit_affiliate_commission`, `sync_affiliate_commissions`: execute revoked from `anon` and `authenticated` (service role only).
5. All other `admin_*`, `ops_auth_*` and `affiliate_request_payout`: execute revoked from `anon`; logged-in users still pass through the existing internal admin gate.

Backend paths keep working: the service role (edge functions) and the gated admin RPCs are not restricted by the trigger.

## 4. Audit of write paths

| Path | Result |
|---|---|
| Direct REST update/insert/upsert/delete on `profiles` | Closed by column grants + trigger (tested) |
| V2 app (`js/v2`) | Never writes to `profiles` |
| Legacy `admin.html` line 656 (client tries to set its own `is_admin`) | Now rejected by the database. Owner accounts are already admin, so nothing breaks |
| Edge functions `payu-webhook`, `request-payout`, `fulfill-payment` | Use the service role; they write name/email/UPI only, never role flags |
| RPCs `admin_run`, `admin_cms`, `admin_approve_manual_payment`, `admin_reject_manual_payment`, `admin_reject_payout`, `admin_resolve_flag`, `admin_scan_hedges`, `admin_affiliate_action`, `admin_approve_affiliate_payment` | Each checks admin / owner before acting (read in full, and tested as a non-admin) |
| `ops_auth_gate`, `ops_auth_payment` | Only promote an account whose login email is one of the two owner emails |
| `admin_purge_account`, `credit_affiliate_commission`, `sync_affiliate_commissions` | Had no check; now not callable from the API |
| `affiliate_request_payout` | Acts only on the caller's own affiliate row; login now required |
| `call_edge_function`, `close_position_atomic`, `market_holiday_extend_challenges` | Already not callable from the API |
| Triggers on `auth.users` / `profiles` | None existed, so sign-up creates no profile row |

## 5. Regression tests (run on production after the fix): 137 of 137 passed

Script: `tests/security_regression.py`. Simulated sessions run inside rolled-back transactions; real API tests used two temporary accounts, both deleted afterwards.

| Group | Checks | Result |
|---|---|---|
| All 8 existing non-admin customers: cannot set own `is_admin`, `is_sub_admin`, `is_banned` (either way), `payout_locked` (either way), `email`, `id`, `created_at` | 9 | Pass, 8/8 denied each |
| Same 8 customers can still edit own name / phone / PAN / UPI | 1 | Pass |
| Cannot edit another profile, delete, upsert `is_admin`, truncate | 4 | Pass |
| All 8 customers see 0 rows of other customers in profiles, payments, payouts, accounts, orders, positions, audit_log and 5 V2 tables | 12 | Pass |
| Non-admin: `is_admin()` false; 3 ungated RPCs not executable; 10 admin RPCs refuse | 14 | Pass |
| Both administrators: still admin, read all 10 profiles / 43 payments / 1 payout, pass both ops gates; cannot change own role via API | 4 | Pass |
| Newly registered account (real API): cannot insert a profile, with or without `is_admin`; cannot PATCH `is_admin` | 3 | Pass |
| Customer with a profile row (real API): PATCH of each of the 4 flags rejected, mixed PATCH rejected, name/UPI edit works, flags unchanged in database, `is_admin()` false | 8 | Pass |
| Both API accounts: no other customer's rows in 8 legacy tables, no PAN/phone/UPI of others, cannot edit or delete another profile, 6 RPC checks | 34 | Pass |
| No login (real API): 7 RPCs blocked, 4 tables return nothing, profile insert rejected | 12 | Pass |
| Cleanup: both test users deleted | 2 | Pass |
| Integrity: `profiles` identical before/after; 23 tables equal to backup; 29 auth users; 2 admins; 6 trading cron jobs paused; 7 retired endpoints still HTTP 410 | 34 | Pass |

Local suites unchanged: 23 migration checks pass.

## 6. Historical log review

| Source | Period available | Finding |
|---|---|---|
| Current `profiles` state | now | Exactly 2 admins, both are the two owner-email accounts. 0 sub-admins. 0 banned. No customer holds a role flag. |
| `audit_log` (521 rows) | 16 Jul to 28 Nov 2026 | 35 admin/CMS/payout events. Every one was performed by one of the two owner admin accounts. No role-change events exist, because the old system never logged profile changes. |
| API gateway logs | 17 to 29 Nov 2026 (12 days read) | No write request to `profiles` other than this test. 17 admin RPC calls (26 and 28 Nov), all made by an owner admin account from the admin page; they match the 3 manual payment approvals recorded on those dates. No call to `admin_purge_account`. |
| Auth audit log | none | Empty; Supabase is not keeping it for this project. |

Limits of this review:
- Profile changes before 17 Nov are not logged anywhere. A customer who made themselves admin, read data and set the flag back would leave no trace. Reads of customer data are not logged at all.
- 9 `admin_delete_account` and 7 `admin_delete_payment` events on 23 Jul 2026 were done by an owner admin account. If you did not do these, tell me.

## 7. Assessment: restrictions and incident reporting

- No evidence of unauthorized privilege change or data access was found, so no account was restricted and no customer was banned or locked.
- Because pre-17-Nov access cannot be ruled out from logs, this is "no evidence found", not "proven no access".
- Whether a personal-data breach notification is needed (DPDP Act / CERT-In) is a legal question. On the evidence above there is no confirmed breach; a lawyer should confirm that no report is required. This report is not legal advice.

## 8. Still open

- Role changes (granting or removing admin/sub-admin, ban, payout lock) now only work through the gated admin RPCs or the Supabase dashboard. That is intended.
- Profile-change and admin-read auditing does not exist yet. Recommended before merge: an audit trigger on `profiles`.
- Sub-admins (none exist today) are allowed by the legacy gate to call account/payment delete actions. Deletes are blocked by the V2 triggers, but the gate should be tightened when the legacy admin is replaced.
- The owner allow-list is hard-coded by email inside several database functions.
- `backup_20261129_sec` holds a copy of customer data inside the database. Keep it until the merge is done, then decide when to drop it.
- Merge of `fundednote-v2` into `main` is still on hold, as instructed.

---

# Stabilization hardening (29 Nov 2026, second pass)

## 9. Independent audit findings and fixes (`supabase/migrations/20261129020000_v2_stabilization.sql`)
| Finding | Risk | Fix |
|---|---|---|
| `anon`/`authenticated` held INSERT/UPDATE/DELETE/TRUNCATE grants on every legacy table; RLS was the only barrier | Medium (one policy mistake away from writes; TRUNCATE ignores RLS) | Revoked. Legacy tables are read-only for API roles; no TRUNCATE/TRIGGER/REFERENCES anywhere |
| Legacy admin RPCs (`admin_run` incl. `delete_account`/`delete_payment`/`delete_trader`, `admin_approve_manual_payment`, `admin_cms`, affiliate and ops gates) callable by any logged-in user, protected only by an internal check that also accepts sub-admins and an email allowlist | High (destructive paths; the July deletions used `admin_run`) | Execute revoked from API roles (service role only). V2 console uses new owner-only RPCs |
| `affiliate_request_payout`, `generate_affiliate_code`, `challenge_expires_at`, trigger functions executable by API roles | Low | Revoked |
| 12 legacy edge functions still live (payment webhooks/verification, payout request, position close/update, positions read, trader emails, legacy admin, daily/monitor crons) | High (could fulfil a payment or create challenge accounts) | All guarded by `v2-guard.ts`, return HTTP 410. Only `cron-watchdog` (daily digest, needs cron secret) and `get-site-config` stay live |
| `notify-trader` failed to boot (imported a template missing from `_shared/email.ts`) | Low | Fixed import; now 410 |
| No audit of profile changes or customer-data reads | Medium (evidence gap) | `v2_profile_audit` trigger (PAN/phone/UPI values redacted) and `v2_admin_access_log` (every lookup needs a reason); both append-only |
| Obsolete `/admin` and `/sub-admin` pages | Medium | Deleted. Both redirect to `/app#/admin`, which checks `profiles.is_admin` |
| Storage, realtime, public views | None | 0 buckets, 0 policies, 0 realtime tables. `v_hedge_suspects` is `security_invoker` and read-only |
| Sub-admin role | Low | 0 sub-admins. `is_admin()` (legacy RLS) still treats sub-admins as staff; V2 RPCs accept owners only |

Rollback: grants and function ACLs before this pass are saved machine-locally (`pre_state_stabilization.json`).
Legacy edge functions come back with the Supabase secret `LEGACY_TRADING_ENABLED=true` (not recommended).

## 10. Regression results
| Suite | Where | Result |
|---|---|---|
| `tests/security_regression.py` (profile escalation, cross-customer isolation, admins, new users, anon) | production | **137 / 137** |
| `tests/stabilization_regression.py` (privileges, V2 admin RPCs for 8 customers + 2 owners, reconciliation rules, audited lookup, profile audit, onboarding of a new user through the real API, anon, 19 retired endpoints, cron, data integrity) | production | **112 / 112** |
| `tests/restore_test.py` (isolated restore drill) | throwaway Docker Postgres 16 | **23 / 23 tables identical** (row count + content hash) |
| `tests/migration_test.sh` (V2 schema, RLS, delete blocks) | throwaway Docker Postgres | **23 / 23** |
| `tests/guard_test.ts` (19 functions guarded) | Deno | **3 / 3** |
| `tests/logic.test.mjs` | Node | **15 / 15** |
| `tests/e2e_smoke.py` (desktop + mobile, incl. new admin tabs) | local browser | **32 / 32** |

All production test writes were rolled back. One temporary test user was created and deleted, and none of its data is left.
Legacy tables are unchanged (count and content hash before and after). Live row counts equal the pre-fix backup.

## 11. Backup and restoration procedure
1. **In-database checkpoint:** schema `backup_20261129_sec` holds 23 tables, with no `anon`/`authenticated` access.
2. **Machine-local copy:** `/home/ubuntu/backups/sec-20261129/` (mode 700/600, never committed) holds per-table JSON,
   `schema.sql`, `pre_state.json` and `pre_state_stabilization.json`. Copy it to encrypted owner-controlled storage.
3. **Tested restore drill:** `python3 tests/restore_test.py <backup_dir>` creates a disposable Postgres container, rebuilds
   the 23 tables from `schema.sql`, loads the JSON and compares hashes with the in-database checkpoint. Result: 23/23 identical.
4. **Production table restore (only with owner approval):** for table `T`, in one transaction, disable the V2
   delete-block trigger, run `insert into public.T select * from backup_20261129_sec.T on conflict do nothing`, re-enable
   it, then verify with the hash query in `restore_test.py`. Missing rows are re-added; nothing is overwritten.
5. **Gap:** PITR is off and there are no managed backups. A paid add-on or scheduled off-site `pg_dump` is recommended (not purchased).
