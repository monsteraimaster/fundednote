#!/usr/bin/env bash
# Applies the V2 migration to a throwaway Postgres (Docker) with stand-in legacy tables and checks
# that legacy rows survive, deletes are blocked and row level security isolates users.
set -euo pipefail
cd "$(dirname "$0")/.."
N=fn2-migtest; docker rm -f $N >/dev/null 2>&1 || true
docker run -d --name $N -e POSTGRES_PASSWORD=x postgres:16-alpine >/dev/null
trap 'docker rm -f $N >/dev/null 2>&1' EXIT
for i in $(seq 1 40); do docker exec $N pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done; sleep 2
q() { docker exec -i $N psql -U postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
q <<'SQL'
create role anon nologin; create role authenticated nologin; create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table public.profiles (id uuid primary key, is_admin boolean default false);
create table public.accounts (id serial primary key, user_id uuid, balance numeric);
create table public.payments (id serial primary key, user_id uuid, amount numeric);
create table public.payouts (id serial primary key, user_id uuid, amount numeric);
insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b'), ('00000000-0000-0000-0000-0000000000ad');
insert into public.profiles values ('00000000-0000-0000-0000-0000000000ad', true);
insert into public.accounts (user_id, balance) values ('00000000-0000-0000-0000-00000000000a', 500000);
insert into public.payments (user_id, amount) values ('00000000-0000-0000-0000-00000000000a', 999);
insert into public.payouts (user_id, amount) values ('00000000-0000-0000-0000-00000000000a', 1200);
SQL
q < supabase/migrations/20261129000000_v2_core.sql
q < supabase/migrations/20261129000000_v2_core.sql   # must be safe to run twice
q -c "grant usage on schema public, auth to anon, authenticated; grant all on all tables in schema public to anon, authenticated; grant usage on all sequences in schema public to anon, authenticated; grant execute on all functions in schema public, auth to anon, authenticated;"
pass=0; fail=0
t() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
as() { echo "set role $1; set request.jwt.claim.sub = '$2'; $3" | q 2>&1 | tail -1; }
A=00000000-0000-0000-0000-00000000000a; B=00000000-0000-0000-0000-00000000000b; AD=00000000-0000-0000-0000-0000000000ad
t "legacy rows intact" "$(q -c "select (select count(*) from accounts)+(select count(*) from payments)+(select count(*) from payouts)")" 3
for tb in accounts payments payouts; do t "delete blocked on $tb" "$(q -c "delete from $tb" 2>&1 | grep -c 'cannot be deleted')" 1; done
t "legacy rows still intact" "$(q -c "select count(*) from accounts")" 1
t "plans seeded" "$(q -c "select string_agg(id, ',' order by sort) from v2_plans")" "free,pro,business"
q -c "insert into v2_opportunities (slug,name,provider,type,summary,eligibility,source_url) values ('test-scheme','T','P','grant','s','e','https://example.gov.in/')" 
t "new opportunity defaults to unverified" "$(q -c "select verification_status from v2_opportunities")" unverified
t "non-https source rejected" "$(q -c "insert into v2_opportunities (slug,name,provider,type,summary,eligibility,source_url) values ('test-scheme-2','T','P','grant','s','e','http://x.in')" 2>&1 | grep -c violates)" 1
t "anon can read published directory" "$(as anon '' "select count(*) from v2_opportunities")" 1
t "user cannot verify an opportunity" "$(as authenticated $A "update v2_opportunities set verification_status='verified' returning 1" | grep -c '^1$')" 0
t "admin can verify" "$(as authenticated $AD "update v2_opportunities set verification_status='verified', verified_at=now(), verified_by='$AD' returning 1")" 1
as authenticated $A "insert into v2_business_profiles (user_id, data) values ('$A', '{\"n\":1}')" >/dev/null
as authenticated $A "insert into v2_documents (user_id, kind, title, content) values ('$A','plan','t','{}')" >/dev/null
t "owner reads own profile" "$(as authenticated $A "select count(*) from v2_business_profiles")" 1
t "other user sees no profiles" "$(as authenticated $B "select count(*) from v2_business_profiles")" 0
t "other user sees no documents" "$(as authenticated $B "select count(*) from v2_documents")" 0
t "cannot write a profile for someone else" "$(as authenticated $B "insert into v2_business_profiles (user_id) values ('$A')" | grep -c 'row-level security')" 1
t "mock subscription allowed" "$(as authenticated $A "insert into v2_subscriptions (user_id, plan_id) values ('$A','pro') returning is_mock")" t
t "non-mock subscription rejected" "$(as authenticated $B "insert into v2_subscriptions (user_id, plan_id, is_mock) values ('$B','pro', false)" | grep -c -E 'violates|row-level')" 1
t "user cannot edit plans" "$(as authenticated $A "update v2_plans set price_inr=0 returning 1" | grep -c '^1$')" 0
as authenticated $A "insert into v2_legacy_claims (user_id, details, amount_claimed) values ('$A','payout pending since october', 1200)" >/dev/null
t "claim cannot be self-settled" "$(as authenticated $A "update v2_legacy_claims set status='settled' returning 1" | grep -c '^1$')" 0
t "other user cannot see claim" "$(as authenticated $B "select count(*) from v2_legacy_claims")" 0
t "admin sees claim" "$(as authenticated $AD "select count(*) from v2_legacy_claims")" 1
t "anon can log an error" "$(as anon '' "insert into v2_error_log (message) values ('boom')" | grep -c -i error)" 0
t "user cannot read error log" "$(as authenticated $A "select count(*) from v2_error_log")" 0
echo "$pass passed, $fail failed"; [ "$fail" = 0 ]
