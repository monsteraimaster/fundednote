# Legacy payment reconciliation

## Scope
There are 16 legacy payment rows with no linked customer (`payments.user_id is null`), totalling ₹20,997. All are
`manual_upi`: 14 are `created` and 2 are `rejected`. **None is treated as received money.** `created` means a buyer
opened a checkout; `rejected` means an admin did not accept it. Only a matching bank-statement entry can show funds arrived.

## Rules enforced by the database (`supabase/migrations/20261129020000_v2_stabilization.sql`)
- The workflow never updates, links or deletes a `payments` row. `payments` is read-only for API roles and delete-blocked by trigger.
- `v2_admin_unlinked_payments()` lists the 16 rows for owner admins only (`profiles.is_admin`). It shows buyer email,
  phone and UTR masked, plus whether a gateway reference exists. Other callers get "Admin access required".
- `v2_admin_reconcile(payment, action, note, evidence_ref, proposed_email, confirm)` appends one row to
  `v2_payment_reconciliation`:
  | Action | New state | Requirements |
  |---|---|---|
  | `note` | unchanged | note of at least 5 characters |
  | `evidence_requested` | evidence_requested | note |
  | `bank_confirmed` | bank_confirmed | note, bank statement reference, `CONFIRM` |
  | `not_received` | not_received | note, `CONFIRM` |
  | `customer_proposed` | unchanged | note, existing customer email, `CONFIRM`. It records a proposal only; no link is made |
- Every row stores the payment, prior state, new state, evidence reference, note, proposed customer, admin ID and time.
- `v2_payment_reconciliation` is append-only. A trigger refuses UPDATE and DELETE, even for the database owner, and
  API roles have SELECT only (owner admins via RLS).
- Only unlinked payments can be reconciled here.

## Admin console (`/app#/admin/payments`)
The list shows date, amount, legacy status (labelled "not confirmed"), masked buyer, masked UTR, reconciliation state
and number of steps. Each payment's page shows the available evidence, its full history and a form. Decisions need
`CONFIRM` typed in the form and a browser confirmation prompt.

## Linking a payment to a customer (not automated)
Linking is not built on purpose. After a `bank_confirmed` entry and a `customer_proposed` entry, an owner can decide
offline. Any later database change to `payments.user_id` needs separate explicit approval and its own audit entry.

## Verification (production, 29 Nov 2026)
Covered by `tests/stabilization_regression.py`:
- Both owner admins see 16 rows totalling ₹20,997.
- Customers, new users and anonymous callers are refused.
- `bank_confirmed` without evidence or `CONFIRM` is refused.
- A proposal does not link the payment.
- The log cannot be edited or deleted.

All test writes were rolled back, so no reconciliation entries exist yet.
