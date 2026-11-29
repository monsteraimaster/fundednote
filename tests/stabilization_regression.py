# Production stabilization regression (least privilege, reconciliation, lookup audit, onboarding, retired endpoints).
# Needs SUPABASE_ACCESS_TOKEN. Creates and deletes one test user; every other write is inside a rolled-back transaction.
# Run: cd tests && python3 stabilization_regression.py
from common import *
import secrets
anon, svc = keys()
A = {"apikey": svc, "Authorization": "Bearer " + svc}
def tx(uid, stmt, role="authenticated"):
    q = f"""begin; set local role {role}; select set_config('request.jwt.claims', '{{"sub":"{uid}","role":"authenticated"}}', true); {stmt}; rollback;"""
    return mgmt("/database/query", "POST", {"query": q})
err = lambda s, r, word: s >= 400 and word.lower() in json.dumps(r).lower()
profs = sql("select id, coalesce(is_admin,false) a, coalesce(is_sub_admin,false) s from profiles order by created_at")
non = [p["id"] for p in profs if not p["a"] and not p["s"]]; adm = [p["id"] for p in profs if p["a"]]
pay = sql("select id from payments where user_id is null order by created_at limit 1")[0]["id"]
LEGACY = ["accounts", "payments", "payouts", "orders", "positions", "audit_log", "profiles", "affiliates", "affiliate_commissions", "daily_stats", "level_config", "app_features", "app_config", "appeals", "flags"]
before = {t: sql(f"select count(*)::int n, md5(coalesce(string_agg(md5(x::text),'' order by md5(x::text)),'')) h from public.{t} x")[0] for t in LEGACY}

# 1. Privileges: no destructive/legacy RPC or write grant reachable from API roles
r = sql("""select p.proname, has_function_privilege('anon',p.oid,'execute') a, has_function_privilege('authenticated',p.oid,'execute') u
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef""")
allowed_u = {"is_admin", "is_ops_staff", "v2_is_admin", "v2_admin_unlinked_payments", "v2_admin_reconcile", "v2_admin_customer_lookup"}
ok("security definer functions callable by authenticated are only the 6 gated/boolean ones", {x["proname"] for x in r if x["u"]} <= allowed_u, sorted(x["proname"] for x in r if x["u"]))
ok("security definer functions callable by anon are only is_admin/is_ops_staff/v2_is_admin", {x["proname"] for x in r if x["a"]} <= {"is_admin", "is_ops_staff", "v2_is_admin"}, sorted(x["proname"] for x in r if x["a"]))
r = sql("""select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and not p.prosecdef
 and p.proname not in ('v2_mask','v2_mask_email') and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))""")
ok("no other public function is executable by API roles", r[0]["n"] == 0, r)
r = sql("""select table_name, grantee, privilege_type from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated')
 and (privilege_type in ('TRUNCATE','REFERENCES','TRIGGER') or (table_name not like 'v2\\_%' and privilege_type in ('INSERT','UPDATE','DELETE')))""")
ok("legacy tables: no INSERT/UPDATE/DELETE grant; no TRUNCATE/TRIGGER/REFERENCES anywhere", r == [], r[:5])
r = sql("select column_name from information_schema.column_privileges where table_schema='public' and table_name='profiles' and grantee='authenticated' and privilege_type='UPDATE' order by 1")
ok("profiles: authenticated may update only full_name, pan, phone, upi_id", [x["column_name"] for x in r] == ["full_name", "pan", "phone", "upi_id"], r)
r = sql("select has_schema_privilege('anon','backup_20261129_sec','usage') a, has_schema_privilege('authenticated','backup_20261129_sec','usage') u, (select count(*)::int from pg_tables where schemaname='backup_20261129_sec') t")
ok("backup schema: 23 tables, no anon/authenticated access", r[0]["t"] == 23 and not r[0]["a"] and not r[0]["u"], r)
r = sql("select count(*)::int n from storage.buckets"); ok("storage: no buckets", r[0]["n"] == 0, r)
r = sql("select count(*)::int n from pg_publication_tables where pubname='supabase_realtime'"); ok("realtime: no published tables", r[0]["n"] == 0, r)
r = sql("select count(*)::int n from pg_policies where schemaname='public' and cmd in ('INSERT','UPDATE','DELETE','ALL') and tablename not like 'v2\\_%' and tablename not in ('profiles','app_config','appeals')")
ok("no write policies on legacy tables (other than profiles self-edit)", r[0]["n"] == 0, r)

# 2. Non-admin customers cannot use V2 admin RPCs or read admin audit tables
for u in non:
    res = [err(*tx(u, "select count(*) from v2_admin_unlinked_payments()"), "admin access required"),
           err(*tx(u, f"select v2_admin_reconcile('{pay}','note','attempt by customer')"), "admin access required"),
           err(*tx(u, "select v2_admin_customer_lookup('a@b.c','attempt by customer')"), "admin access required")]
    s, r = tx(u, "select (select count(*) from v2_payment_reconciliation) + (select count(*) from v2_admin_access_log) + (select count(*) from v2_profile_audit) n")
    res.append(s < 300 and r[0]["n"] == 0)
    for fn in ["admin_run('freeze_account','{}')", "admin_approve_manual_payment(gen_random_uuid(),'x')", "affiliate_request_payout()", "ops_auth_gate('x')"]:
        res.append(err(*tx(u, f"select {fn}"), "permission denied"))
    ok(f"non-admin {u[:8]}: V2 admin RPCs refused, audit tables empty, legacy RPCs denied", all(res), res)

# 3. Owner admins: reconciliation and audited lookup work, rules enforced, nothing auto-assigned
for a in adm:
    s, r = tx(a, "select count(*)::int n, sum(amount)::int s, bool_and(recon_state is not null) st from v2_admin_unlinked_payments()")
    ok(f"admin {a[:8]}: sees 16 unlinked payments totalling ₹20,997", s < 300 and r[0]["n"] == 16 and r[0]["s"] == 20997, r)
    s, r = tx(a, "select count(*)::int n from v2_admin_unlinked_payments() where buyer_email_masked like '%•••@%' or buyer_email_masked is null")
    ok(f"admin {a[:8]}: buyer emails are masked in the list", s < 300 and r[0]["n"] == 16, r)
    ok(f"admin {a[:8]}: 'funds received' without bank reference refused", err(*tx(a, f"select v2_admin_reconcile('{pay}','bank_confirmed','checked statement',null,null,'CONFIRM')"), "bank statement reference"))
    ok(f"admin {a[:8]}: decision without CONFIRM refused", err(*tx(a, f"select v2_admin_reconcile('{pay}','not_received','checked statement','STMT-1')"), "CONFIRM"))
    ok(f"admin {a[:8]}: empty note refused", err(*tx(a, f"select v2_admin_reconcile('{pay}','note','x')"), "note"))
    ok(f"admin {a[:8]}: linked payment cannot be reconciled here", err(*tx(a, "select v2_admin_reconcile((select id from payments where user_id is not null limit 1),'note','attempt on linked')"), "unlinked"))
    s, r = tx(a, f"""select v2_admin_reconcile('{pay}','note','test note') i1, v2_admin_reconcile('{pay}','bank_confirmed','matched statement','STMT-TEST-1',null,'CONFIRM') i2,
      v2_admin_reconcile('{pay}','customer_proposed','proposed for test',null,(select email from profiles where id='{non[0]}'),'CONFIRM') i3""")
    ok(f"admin {a[:8]}: note, funds-received (with evidence) and customer proposal recorded", s < 300 and r[0]["i1"] and r[0]["i2"] and r[0]["i3"], r)
    s, r = tx(a, f"""select v2_admin_reconcile('{pay}','customer_proposed','proposed for test',null,(select email from profiles where id='{non[0]}'),'CONFIRM') i;
      select (select user_id from payments where id='{pay}') is null still_unlinked, (select count(*)::int from v2_payment_reconciliation where payment_id='{pay}') logs,
      (select new_state from v2_payment_reconciliation where payment_id='{pay}' order by id desc limit 1) st, (select admin_id from v2_payment_reconciliation order by id desc limit 1)='{a}' who""")
    ok(f"admin {a[:8]}: proposal does not link the payment; audit row has admin and state", s < 300 and r[0]["still_unlinked"] and r[0]["logs"] >= 1 and r[0]["who"], r)
    ok(f"admin {a[:8]}: reconciliation log cannot be updated via API", err(*tx(a, "update v2_payment_reconciliation set note='changed'"), "permission denied"))
    ok(f"admin {a[:8]}: reconciliation log cannot be deleted via API", err(*tx(a, "delete from v2_payment_reconciliation"), "permission denied"))
    s, r = tx(a, f"select v2_admin_customer_lookup((select email from profiles where id='{non[0]}'),'support test') j; select count(*)::int n from v2_admin_access_log where admin_id='{a}' and reason='support test'")
    ok(f"admin {a[:8]}: customer lookup is logged", s < 300 and r[0]["n"] == 1, r)
    s, r = tx(a, f"select v2_admin_customer_lookup((select email from profiles where pan is not null limit 1),'support test')->'profile' p")
    pj = (r[0]["p"] if s < 300 else {}) or {}
    ok(f"admin {a[:8]}: lookup masks PAN/phone/UPI", s < 300 and all((pj.get(k) is None) or "•" in str(pj.get(k)) for k in ["pan", "phone", "upi_id"]), {k: bool(pj.get(k)) for k in ["pan", "phone", "upi_id"]})
    ok(f"admin {a[:8]}: legacy admin_run retired for API callers", err(*tx(a, "select admin_run('delete_account','{}')"), "permission denied"))
    ok(f"admin {a[:8]}: admin_purge_account retired for API callers", err(*tx(a, "select admin_purge_account(gen_random_uuid())"), "permission denied"))
ok("append-only: even the database owner cannot alter reconciliation history", err(*mgmt("/database/query", "POST", {"query": f"begin; insert into v2_payment_reconciliation(payment_id,action,prior_state,new_state,note,admin_id) values('{pay}','note','unreconciled','unreconciled','owner test','{adm[0]}'); delete from v2_payment_reconciliation; rollback;"}), "cannot be changed"))

# 4. Profile change audit (values of PAN/phone/UPI never stored)
u = non[0]
s, r = tx(u, f"update profiles set phone=coalesce(phone,'')||'9', full_name=coalesce(full_name,'')||' ' where id='{u}'; select changed_fields, old_values, new_values, actor from v2_profile_audit order by id desc limit 1", role="postgres")
s2, r2 = mgmt("/database/query", "POST", {"query": f"""begin; set local role authenticated; select set_config('request.jwt.claims','{{"sub":"{u}","role":"authenticated"}}',true);
 update profiles set phone=coalesce(phone,'')||'9', full_name=coalesce(full_name,'')||' ' where id='{u}'; reset role;
 select changed_fields, old_values->>'phone' op, new_values->>'phone' np, actor::text a, db_role from v2_profile_audit order by id desc limit 1; rollback;"""})
ok("profile audit: customer self-edit recorded with actor; phone value redacted", s2 < 300 and set(r2[0]["changed_fields"]) == {"phone", "full_name"} and r2[0]["op"] == "redacted" and r2[0]["np"] == "redacted" and r2[0]["a"] == u, r2 if s2 >= 300 else {k: r2[0][k] for k in ["changed_fields", "op", "db_role"]})

# 5. Onboarding with a new account through the real API
em = f"onb-test-{secrets.token_hex(4)}@fundednote.in"; pw = secrets.token_urlsafe(18)
s, _, b = http(SB + "/auth/v1/admin/users", "POST", A, {"email": em, "password": pw, "email_confirm": True}); assert s == 200, (s, b); nid = json.loads(b)["id"]
try:
    s, _, b = http(SB + "/auth/v1/token?grant_type=password", "POST", {"apikey": anon}, {"email": em, "password": pw}); ok("new user: password sign-in works", s == 200, s)
    H = {"apikey": anon, "Authorization": "Bearer " + json.loads(b)["access_token"], "Prefer": "return=representation"}
    s, _, b = http(SB + "/rest/v1/v2_business_profiles", "POST", {**H, "Prefer": "resolution=merge-duplicates,return=representation"}, {"user_id": nid, "data": {"name": "Test Co", "stage": "idea"}}); ok("new user: saves business profile", s in (200, 201), (s, b[:80]))
    s, _, b = http(SB + "/rest/v1/v2_privacy_settings", "POST", {**H, "Prefer": "resolution=merge-duplicates,return=representation"}, {"user_id": nid, "product_emails": False, "usage_analytics": False}); ok("new user: saves privacy settings", s in (200, 201), (s, b[:80]))
    s, _, b = http(SB + "/rest/v1/v2_documents", "POST", H, {"user_id": nid, "kind": "plan", "title": "Test plan", "content": {"s": []}}); ok("new user: saves a document", s in (200, 201), (s, b[:80]))
    s, _, b = http(SB + "/rest/v1/v2_subscriptions", "POST", H, {"user_id": nid, "plan_id": "pro", "status": "active", "is_mock": False}); ok("new user: real (non-mock) subscription rejected", s in (401, 403), s)
    s, _, b = http(SB + "/rest/v1/v2_documents?select=id", "GET", H); ok("new user: reads only own documents", s == 200 and len(json.loads(b)) == 1, s)
    for body in [{"id": nid, "is_admin": True}, {"id": nid, "full_name": "x"}]:
        s, _, b = http(SB + "/rest/v1/profiles", "POST", H, body); ok(f"new user: profile insert {list(body)} rejected", s in (401, 403), s)
    s, _, b = http(SB + "/rest/v1/profiles?id=eq." + nid, "PATCH", H, {"is_admin": True}); ok("new user: PATCH is_admin rejected", s in (401, 403), s)
    for fn, body in [("v2_admin_unlinked_payments", {}), ("v2_admin_customer_lookup", {"p_email": "a@b.c", "p_reason": "attempt"}), ("v2_admin_reconcile", {"p_payment_id": pay, "p_action": "note", "p_note": "attempt"})]:
        s, _, b = http(SB + "/rest/v1/rpc/" + fn, "POST", H, body); ok(f"new user: rpc {fn} refused", s >= 400 and b"Admin access required" in b, (s, b[:60]))
    for fn, body in [("admin_run", {"p_action": "delete_account", "p_payload": {}}), ("admin_purge_account", {"p_account_id": pay}), ("affiliate_request_payout", {})]:
        s, _, b = http(SB + "/rest/v1/rpc/" + fn, "POST", H, body); ok(f"new user: retired rpc {fn} blocked", s in (401, 403, 404), s)
    for t in ["payments", "payouts", "accounts", "v2_payment_reconciliation", "v2_admin_access_log", "v2_profile_audit"]:
        s, _, b = http(SB + f"/rest/v1/{t}?select=*", "GET", H); ok(f"new user: {t} returns no rows", s == 200 and json.loads(b) == [], s)
    for t, body in [("payments", {"amount": 1, "status": "paid"}), ("payouts", {"payout_amount": 1}), ("accounts", {"level": 1})]:
        s, _, b = http(SB + f"/rest/v1/{t}", "POST", H, body); ok(f"new user: insert into {t} rejected", s in (401, 403), s)
finally:
    s, _, _ = http(SB + "/auth/v1/admin/users/" + nid, "DELETE", A); ok("temporary onboarding user deleted", s == 200, s)
    r = sql(f"select (select count(*) from auth.users where id='{nid}') + (select count(*) from v2_documents where user_id='{nid}') + (select count(*) from v2_business_profiles where user_id='{nid}') n")
    ok("no data left from the temporary user", r[0]["n"] == 0, r)

# 6. Anonymous API
H0 = {"apikey": anon, "Authorization": "Bearer " + anon}
for fn in ["v2_admin_unlinked_payments", "v2_admin_customer_lookup", "v2_admin_reconcile", "admin_run", "admin_purge_account"]:
    s, _, b = http(SB + "/rest/v1/rpc/" + fn, "POST", H0, {}); ok(f"no login: rpc {fn} blocked", s in (401, 403, 404), s)
for t in ["v2_payment_reconciliation", "v2_admin_access_log", "v2_profile_audit", "payments", "profiles"]:
    s, _, b = http(SB + f"/rest/v1/{t}?select=*", "GET", H0); ok(f"no login: {t} returns nothing", s in (401, 403) or json.loads(b) == [], s)

# 7. Edge functions: every trading/payment/payout/legacy-admin function retired; digest watchdog still needs its secret
RETIRED = ["place-order", "create-order", "create-affiliate-order", "submit-utr", "get-candles", "get-chain", "dhan-renew-token", "verify-payment", "razorpay-webhook",
           "payu-webhook", "check-payment-status", "close-position", "update-position", "request-payout", "admin-action", "cron-daily", "cron-monitor", "get-positions", "notify-trader"]
for f in RETIRED:
    s, _, b = http(SB + "/functions/v1/" + f, "POST", H0, {}); ok(f"edge {f}: HTTP 410 retired", s == 410 and b"feature_retired" in b, s)
s, _, b = http(SB + "/functions/v1/cron-watchdog", "POST", H0, {}); ok("edge cron-watchdog: refuses calls without the cron secret", s in (401, 403), s)
r = sql("select jobid, active from cron.job where jobid in (1,2,3,4,5,9)"); ok("6 trading cron jobs inactive", len(r) == 6 and not any(x["active"] for x in r), r)

# 8. Data integrity
after = {t: sql(f"select count(*)::int n, md5(coalesce(string_agg(md5(x::text),'' order by md5(x::text)),'')) h from public.{t} x")[0] for t in LEGACY}
ok(f"{len(LEGACY)} legacy tables unchanged by this run (count + content hash)", before == after, [t for t in LEGACY if before[t] != after[t]])
for t in ["accounts", "payments", "payouts", "orders", "positions", "profiles"]:
    r = sql(f"select (select count(*)::int from public.{t}) l, (select count(*)::int from backup_20261129_sec.{t}) b")
    ok(f"{t}: live row count equals pre-fix backup ({r[0]['b']})", r[0]["l"] == r[0]["b"], r)
r = sql("select count(*)::int n, sum(amount)::int s from payments where user_id is null"); ok("16 unlinked payments totalling ₹20,997 preserved", r[0]["n"] == 16 and r[0]["s"] == 20997, r)
p = sum(1 for x in R if x[1]); print(f"\n{p} / {len(R)}"); json.dump(R, open("stab.json", "w"), default=str)
