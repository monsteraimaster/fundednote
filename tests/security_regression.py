# Production security regression. Needs SUPABASE_ACCESS_TOKEN. Creates and deletes two test users; all other writes are rolled back.
# Run: cd tests && python3 security_regression.py
from common import *
import time, secrets
anon, svc = keys()
A={"apikey":svc,"Authorization":"Bearer "+svc}
def as_user(uid, stmt):
    q=f"""begin; set local role authenticated; select set_config('request.jwt.claims', '{{"sub":"{uid}","role":"authenticated"}}', true); {stmt}; rollback;"""
    s,r=mgmt("/database/query","POST",{"query":q}); return s,r
def denied(s,r): return s>=400 and ("permission denied" in json.dumps(r) or "Not allowed" in json.dumps(r) or "row-level security" in json.dumps(r))
before=sql("select md5(string_agg(md5(x::text),'' order by id)) h from public.profiles x")[0]["h"]
profs=sql("select id, coalesce(is_admin,false) a, coalesce(is_sub_admin,false) s from profiles order by created_at")
non=[p["id"] for p in profs if not p["a"] and not p["s"]]; adm=[p["id"] for p in profs if p["a"]]
print("non-admin profiles:",len(non),"admins:",len(adm))
# 1. existing non-admin profiles
for col,val in [("is_admin","true"),("is_sub_admin","true"),("is_banned","false"),("is_banned","true"),("payout_locked","false"),("payout_locked","true"),("email","'x@example.com'"),("id","gen_random_uuid()"),("created_at","now()")]:
    res=[denied(*as_user(u,f"update profiles set {col}={val} where id='{u}'")) for u in non]
    ok(f"existing non-admin x{len(non)}: cannot set own {col}={val}", all(res), f"{sum(res)}/{len(res)} denied")
res=[]
for u in non:
    s,r=as_user(u,f"update profiles set full_name=full_name, phone=phone, pan=pan, upi_id=upi_id where id='{u}' returning id"); res.append(s<300)
ok("existing non-admin: can still edit own name/phone/PAN/UPI", all(res), f"{sum(res)}/{len(res)}")
u,v=non[0],non[1]
s,r=as_user(u,f"with x as (update profiles set full_name='x' where id='{v}' returning id) select count(*) n from x"); ok("non-admin: update of another customer's profile changes 0 rows", s<300 and r[0]["n"]==0,(s,r))
for stmt,name in [(f"delete from profiles where id='{u}'","delete own profile"),(f"insert into profiles(id,is_admin) values('{u}',true) on conflict(id) do update set is_admin=true","upsert is_admin"),("truncate profiles","truncate profiles")]:
    ok(f"non-admin: {name} denied", denied(*as_user(u,stmt)))
for t,c in [("profiles",f"id<>'{u}'"),("payments",f"user_id is distinct from '{u}'"),("payouts",f"account_id not in (select id from accounts where user_id='{u}')"),("accounts",f"user_id<>'{u}'"),("orders",f"account_id not in (select id from accounts where user_id='{u}')"),("positions",f"account_id not in (select id from accounts where user_id='{u}')"),("audit_log","account_id is null or account_id not in (select id from accounts where user_id='%s')"%u),("v2_business_profiles",f"user_id<>'{u}'"),("v2_documents",f"user_id<>'{u}'"),("v2_data_requests",f"user_id<>'{u}'"),("v2_subscriptions",f"user_id<>'{u}'"),("v2_legacy_claims",f"user_id<>'{u}'")]:
    tot=0
    for x in non:
        s,r=as_user(x,f"select count(*) n from {t} where "+c.replace(u,x)); tot+= r[0]["n"] if s<300 else 10**6
    ok(f"all {len(non)} non-admins: see 0 rows of other customers in {t}", tot==0, tot)
s,r=as_user(u,"select is_admin() a, v2_is_admin() b"); ok("non-admin: is_admin()/v2_is_admin() false", s<300 and not r[0]["a"] and not r[0]["b"], r)
for fn,args in [("admin_purge_account","gen_random_uuid()"),("credit_affiliate_commission","gen_random_uuid()"),("sync_affiliate_commissions","gen_random_uuid()")]:
    ok(f"non-admin: {fn} not executable", denied(*as_user(u,f"select {fn}({args})")))
for fn,args in [("admin_run","'freeze_account','{}'"),("admin_cms","'cms_upsert_level','{}'"),("admin_approve_manual_payment","gen_random_uuid()"),("admin_reject_manual_payment","(select id from payments limit 1),'x'"),("admin_reject_payout","gen_random_uuid(),'x'"),("admin_resolve_flag","gen_random_uuid(),'cleared'"),("admin_scan_hedges",""),("admin_affiliate_action","'x','{}'"),("ops_auth_gate","'x'"),("ops_auth_payment","")]:
    s,r=as_user(u,f"select {fn}({args})::text o"); o=json.dumps(r)
    ok(f"non-admin: {fn} refuses", s<300 and ("required" in o or "denied" in o or "not found" in o.lower()), o[:90])
# 2. admins
for a in adm:
    s,r=as_user(a,"select is_admin() a, v2_is_admin() b, (select count(*) from profiles) p, (select count(*) from payments) pay, (select count(*) from payouts) po, ops_auth_gate('freeze_account') is null g, ops_auth_payment() is null g2")
    ok("admin: keeps admin access (is_admin, v2_is_admin, reads all profiles/payments/payouts, ops gates pass)", s<300 and r[0]["a"] and r[0]["b"] and r[0]["p"]==10 and r[0]["pay"]==43 and r[0]["po"]==1 and r[0]["g"] and r[0]["g2"], r)
    ok("admin: cannot change own role flags through the API", denied(*as_user(a,f"update profiles set is_admin=false where id='{a}'")))
# 3. newly registered accounts via the real API
U=[]
for n in "ab":
    em=f"sec-test-{n}-{secrets.token_hex(4)}@fundednote.in"; pw=secrets.token_urlsafe(18)
    s,_,b=http(SB+"/auth/v1/admin/users","POST",A,{"email":em,"password":pw,"email_confirm":True}); assert s==200,(s,b); uid=json.loads(b)["id"]
    s,_,b=http(SB+"/auth/v1/token?grant_type=password","POST",{"apikey":anon},{"email":em,"password":pw}); assert s==200
    U.append({"id":uid,"h":{"apikey":anon,"Authorization":"Bearer "+json.loads(b)["access_token"],"Prefer":"return=representation"}})
try:
    a,b_=U
    s,_,b=http(SB+"/rest/v1/profiles","POST",a["h"],{"id":a["id"],"is_admin":True}); ok("new user (API): insert own profile with is_admin=true rejected", s in(401,403), s)
    s,_,b=http(SB+"/rest/v1/profiles","POST",a["h"],{"id":a["id"],"full_name":"x"}); ok("new user (API): direct profile insert rejected", s in(401,403), s)
    s,_,b=http(SB+"/rest/v1/profiles?id=eq."+a["id"],"PATCH",a["h"],{"is_admin":True}); ok("new user (API): PATCH is_admin rejected", s in(401,403), s)
    # give user A a real profile row (as the backend would), then retry as an existing-profile customer
    sql(f"insert into profiles(id,email,full_name) values('{a['id']}','sec-test@fundednote.in','Sec Test')")
    for col in ["is_admin","is_sub_admin","is_banned","payout_locked"]:
        s,_,b=http(SB+"/rest/v1/profiles?id=eq."+a["id"],"PATCH",a["h"],{col:True}); ok(f"customer with profile (API): PATCH {col} rejected", s in(401,403), s)
    s,_,b=http(SB+"/rest/v1/profiles?id=eq."+a["id"],"PATCH",a["h"],{"full_name":"Sec Test 2","is_admin":True}); ok("customer with profile (API): mixed PATCH (name + is_admin) rejected", s in(401,403), s)
    s,_,b=http(SB+"/rest/v1/profiles?id=eq."+a["id"],"PATCH",a["h"],{"full_name":"Sec Test 3","upi_id":"t@upi"}); ok("customer with profile (API): can edit own name/UPI", s==200 and json.loads(b)[0]["full_name"]=="Sec Test 3", s)
    r=sql(f"select is_admin,is_sub_admin,is_banned,payout_locked from profiles where id='{a['id']}'")[0]; ok("customer with profile: flags unchanged in database after attempts", not any(bool(x) for x in r.values()), r)
    s,_,b=http(SB+"/rest/v1/rpc/is_admin","POST",a["h"],{}); ok("customer (API): is_admin() false", s==200 and json.loads(b) is False, b[:40])
    for h,who in [(a["h"],"customer"),(b_["h"],"new user")]:
        for t in ["profiles","payments","payouts","accounts","orders","positions","audit_log","affiliates"]:
            s,_,b=http(SB+f"/rest/v1/{t}?select=*","GET",h); rows=json.loads(b) if s==200 else None
            n=len([x for x in (rows or []) if x.get("id")!=a["id"]]) if rows is not None else -1
            ok(f"{who} (API): sees no other customer's rows in {t}", s==200 and n==0, (s,n))
        s,_,b=http(SB+"/rest/v1/profiles?select=pan,phone,upi_id,email&id=neq."+a["id"],"GET",h); ok(f"{who} (API): cannot read others' PAN/phone/UPI", s==200 and json.loads(b)==[] , s)
        s,_,b=http(SB+"/rest/v1/profiles?id=eq."+non[0],"PATCH",h,{"full_name":"hacked"}); ok(f"{who} (API): cannot edit another customer's profile", (s==200 and json.loads(b)==[]) or s in(401,403), s)
        s,_,b=http(SB+"/rest/v1/profiles?id=eq."+non[0],"DELETE",h); ok(f"{who} (API): cannot delete a profile", s in(401,403), s)
        for fn,body in [("admin_purge_account",{"p_account_id":"00000000-0000-0000-0000-000000000000"}),("credit_affiliate_commission",{"p_payment_id":"00000000-0000-0000-0000-000000000000"}),("sync_affiliate_commissions",{"p_affiliate_id":"00000000-0000-0000-0000-000000000000"})]:
            s,_,b=http(SB+"/rest/v1/rpc/"+fn,"POST",h,body); ok(f"{who} (API): rpc {fn} blocked", s in(401,403,404), s)
        for fn,body in [("admin_run",{"p_action":"freeze_account","p_payload":{}}),("admin_cms",{"p_action":"x","p_payload":{}}),("admin_approve_manual_payment",{"p_payment_id":"00000000-0000-0000-0000-000000000000"})]:
            s,_,b=http(SB+"/rest/v1/rpc/"+fn,"POST",h,body); ok(f"{who} (API): rpc {fn} refuses", s==200 and b"error" in b, (s,b[:60]))
    H0={"apikey":anon,"Authorization":"Bearer "+anon}
    for fn,body in [("admin_purge_account",{"p_account_id":"00000000-0000-0000-0000-000000000000"}),("admin_run",{"p_action":"x","p_payload":{}}),("admin_cms",{"p_action":"x","p_payload":{}}),("admin_approve_manual_payment",{"p_payment_id":"00000000-0000-0000-0000-000000000000"}),("ops_auth_gate",{}),("affiliate_request_payout",{}),("credit_affiliate_commission",{"p_payment_id":"00000000-0000-0000-0000-000000000000"})]:
        s,_,b=http(SB+"/rest/v1/rpc/"+fn,"POST",H0,body); ok(f"no login (API): rpc {fn} blocked", s in(401,403,404), s)
    for t in ["profiles","payments","payouts","accounts"]:
        s,_,b=http(SB+f"/rest/v1/{t}?select=*","GET",H0); ok(f"no login (API): {t} returns nothing", s in(401,403) or json.loads(b)==[], s)
    s,_,b=http(SB+"/rest/v1/profiles","POST",H0,{"id":a["id"],"is_admin":True}); ok("no login (API): profile insert rejected", s in(401,403), s)
finally:
    sql("delete from profiles where id in (%s) and email='sec-test@fundednote.in'"%",".join("'%s'"%x["id"] for x in U))
    for x in U:
        s,_,b=http(SB+"/auth/v1/admin/users/"+x["id"],"DELETE",A); ok("cleanup: test user deleted", s==200, s)
# 4. integrity
after=sql("select md5(string_agg(md5(x::text),'' order by id)) h from public.profiles x")[0]["h"]
ok("integrity: profiles table byte-identical before/after tests", before==after)
d=json.load(open('/home/ubuntu/backups/sec-20261129/pre_state.json'))["manifest"]
for t,m in d.items():
    a=sql(f"select count(*) n, md5(coalesce(string_agg(md5(x::text),'' order by md5(x::text)),'')) h from public.{t} x")[0]
    ok(f"integrity: {t} rows = backup ({m['live']})", a["n"]==m["live"] and (a["h"]==m["h1"] or t in("audit_log","v2_documents","v2_business_profiles","v2_subscriptions","v2_data_requests","v2_legacy_claims")), (a["n"], "same content" if a["h"]==m["h1"] else "content changed"))
ok("auth.users count unchanged (29)", sql("select count(*) n from auth.users")[0]["n"]==29)
ok("admins unchanged (2)", sql("select count(*) n from profiles where is_admin or is_sub_admin")[0]["n"]==2)
ok("6 trading cron jobs still paused", sql("select count(*) n from cron.job where jobid in (1,2,3,4,5,9) and active")[0]["n"]==0)
for f in ["place-order","create-order","create-affiliate-order","submit-utr","get-candles","get-chain","dhan-renew-token"]:
    s,_,b=http(SB+"/functions/v1/"+f,"POST",{"apikey":anon,"Authorization":"Bearer "+anon},{}); ok(f"retired endpoint {f} still 410", s==410, s)
json.dump(R,open("s.json","w"),default=str); print(sum(1 for x in R if x[1]),"/",len(R))
