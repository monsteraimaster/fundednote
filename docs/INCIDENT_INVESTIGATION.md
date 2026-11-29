# Incident investigation: deletion of 9 accounts and 7 payments on 23 July 2026

Status: **open, awaiting owner confirmation**. Draft for professional (legal / CERT-In / DPDP) review. Not legal advice.
Investigated 29 Nov 2026. No record was restored, changed or deleted during this investigation.
Customer identities are shown only as the first 8 characters of internal IDs. Owner accounts are called "owner admin A/B".

## 1. Summary
Between 12:19:51 and 12:44:04 UTC on 23 July 2026, 16 delete actions were made through the legacy admin console
(`admin_run` actions `delete_account` and `delete_payment`). Every event is attributed in `audit_log.detail.by` to the
same user ID, **owner admin A**, which has `profiles.is_admin = true` and is one of the two owner email accounts.

Whether these actions were made by the owner, and whether they were authorised, **is not established**. The evidence
shows only that an authenticated session of owner admin A made them.

## 2. What was deleted

### Accounts (9 `admin_delete_account` events)
| Time (UTC) | Account | Level | Status at deletion | Belonged to |
|---|---|---|---|---|
| 12:19:51 | e86640ce… | 6 | active | customer c05b22fd |
| 12:19:54 | 1734d2fa… | 6 | active | customer c05b22fd |
| 12:20:02 | b882f402… | 4 | active | customer c05b22fd |
| 12:20:14 | 5f48a6a9… | 1 | failed | owner admin B's user (237d8a4e) |
| 12:20:16 | fd0d2df3… | 1 | failed | customer 9aef1dad |
| 12:20:19 | 096a5403… | 1 | failed | 237d8a4e |
| 12:20:22 | 4370e1d1… | 2 | (not recorded) | 237d8a4e |
| 12:20:25 | 88732bfa… | 1 | (not recorded) | 237d8a4e |
| 12:20:34 | 4c333620… | 3 | (not recorded) | 237d8a4e |

None of the 9 account IDs exist in `accounts` today. The legacy delete path also removed each account's orders,
positions and account-level `audit_log` rows, so their trading history and balances at deletion are not recoverable
from the database.

**Material point:** the 3 active accounts of customer c05b22fd were funded by 3 payments that still exist and are still
marked `paid` and linked to that customer: ₹10,000 (level 6), ₹10,000 (level 6) and ₹1,000 (level 4), all created
21 July 2026, provider `manual_upi`. Two of them carry UTR values that start `123456`, and the third starts `145263`;
these look like test or placeholder entries, but that is not proven. If they were real payments, the customer paid
₹21,000 and the accounts bought with it were deleted two days later. Customer c05b22fd signed up with Google on
18 July 2026 and last signed in on 27 Nov 2026.

### Payments (7 `admin_delete_payment` events)
| Time (UTC) | Payment | Amount | Status at deletion | Associated with |
|---|---|---|---|---|
| 12:43:37 | 33b39979… | ₹10,000 | rejected | customer |
| 12:43:42 | bbc2310d… | ₹200 | rejected | owner |
| 12:43:45 | 701c69c3… | ₹200 | rejected | owner |
| 12:43:49 | c152dc7b… | ₹5,000 | rejected | customer |
| 12:43:50 | f9b5b42d… | ₹200 | rejected | customer |
| 12:43:56 | c98a19b5… | ₹200 | rejected | customer |
| 12:44:04 | 945d528c… | ₹200 | rejected | owner |

All 7 were already `rejected` (funds not accepted as received) when deleted. The audit rows keep the ID, amount, status
and a redacted buyer email; the UTR, buyer details and any review notes are gone.

## 3. Supporting evidence
- `audit_log`: 16 deletion rows (event, timestamp, `detail.by`, account/payment ID, level/amount, status). Preserved in
  the live table, which is delete-blocked by trigger, and in the backup schema `backup_20261129_sec.audit_log`.
- Owner admin A's session history (`auth.refresh_tokens`): 5 tokens issued on 23 July, 2 on 21 July, 1 on 25 July.
  One Windows/Chrome session was active from 16 July. This fits normal owner use that day but does not prove who was at
  the keyboard. Session IPs exist in `auth.sessions` but are not copied into this report.
- One other audit event that day: `account_created` at 11:48:49 UTC.
- No call to `admin_purge_account` was found in the available logs. The deletions used the console's `admin_run` path.

## 4. Recovery options checked
| Source | Result |
|---|---|
| Supabase managed backups | None listed by the Management API |
| Point-in-time recovery | Disabled (`pitr_enabled=false`). WAL-G is enabled on the platform but no restorable backups are offered |
| Edge/API logs | Retention starts 17 Nov 2026, so July is not covered |
| `backup_20261129_sec` (29 Nov) | Taken after the deletions, so the rows are not in it |
| Old exports / local copies | None found in the repository or on this machine |

**Conclusion:** the deleted rows cannot be restored from any source available to this investigation. The audit rows
are the only remaining record. Nothing was restored. Any restoration or compensation needs the owner's explicit approval.

## 5. Evidence gaps
1. There is no independent proof (2FA, device or IP sign-off) that the owner made the deletions.
2. Account balances, equity, orders and positions at deletion are lost.
3. Customer communications about these accounts are not in the database.
4. Before 29 Nov 2026 there was no profile-change audit, so an earlier, now-reverted privilege change cannot be ruled out.
5. Reads of customer data were never logged before the V2 audited lookup.
6. API logs before 17 Nov 2026 are not available.

## 6. Context
Until 29 Nov 2026 two other weaknesses existed: any customer with a profile row could make themselves admin, and
`admin_purge_account` could be called without login. Both are fixed (see `SECURITY_REMEDIATION.md`). No evidence was
found that either was used: the only admins are the two owner accounts, and the July deletions used the owner's ID
through the normal admin path. Because of gap 4, this cannot be fully excluded.

## 7. Questions for the owner (needed to close)
1. Did you, or someone you authorised, make the deletions on 23 July 2026 at 12:19–12:44 UTC?
2. Is customer c05b22fd a real customer or your own test account? Were the ₹10,000 / ₹10,000 / ₹1,000 payments
   (UTRs starting `123456` / `145263`) real bank receipts?
3. Was customer 9aef1dad (₹200 account, never signed in) a real person?
4. Is anyone else able to use owner admin A's Google/email login?

## 8. Reporting considerations (for professional review)
- **CERT-In (6-hour reporting direction of April 2022):** this applies to listed cyber incidents, such as unauthorised
  access. If question 1 is answered "no", treat this as possible account compromise and get advice promptly.
- **DPDP Act 2023 / Rules:** a personal-data breach must be notified to the Board and to affected users. A deletion
  by an unauthorised person would likely count; an owner-authorised deletion of test data would not.
- **Consumer / contractual:** if c05b22fd paid real money, deleting their active accounts may create a refund or
  compensation liability, whatever the security conclusion. Record it as a legacy claim.
- Keep `audit_log`, `backup_20261129_sec` and the machine-local backup unchanged until a lawyer advises otherwise.

## 9. Controls now in place
The legacy console is retired: `admin_run` and `admin_purge_account` are not callable from the API, and `/admin` sends
admins to the V2 console. Legacy financial tables are delete-blocked by trigger and read-only for API roles. Profile
changes are audited (`v2_profile_audit`), customer lookups are logged with a reason (`v2_admin_access_log`), and
reconciliation is append-only.
Recommended: turn on PITR or schedule regular off-site backups (a paid add-on, not purchased), and use 2FA on both
owner Google accounts.
