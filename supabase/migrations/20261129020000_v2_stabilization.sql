-- FundedNote V2 stabilization: least-privilege grants, retire legacy admin RPCs,
-- admin-only legacy payment reconciliation (append-only), audited customer lookup, profile change audit.
-- Additive: no legacy row is modified or deleted.

-- 1. Legacy tables are read-only for API roles (RLS already denied writes; remove the grant layer too).
do $$ declare t text; begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm') and c.relname not like 'v2\_%' loop
    execute format('revoke insert, update, delete, truncate, references, trigger on public.%I from anon, authenticated', t);
  end loop;
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'v2\_%' loop
    execute format('revoke truncate, references, trigger on public.%I from anon, authenticated', t);
    if t <> 'v2_error_log' then execute format('revoke insert, update, delete on public.%I from anon', t); end if;
  end loop;
end $$;
grant update (full_name, phone, pan, upi_id) on public.profiles to authenticated;

-- 2. Legacy trading/payment/affiliate admin RPCs: service role only. V2 admin uses the v2_admin_* RPCs below.
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in (
             'admin_affiliate_action', 'admin_approve_affiliate_payment', 'admin_approve_manual_payment', 'admin_cms',
             'admin_reject_manual_payment', 'admin_reject_payout', 'admin_resolve_flag', 'admin_run', 'admin_scan_hedges',
             'affiliate_request_payout', 'ops_auth_gate', 'ops_auth_payment', 'generate_affiliate_code', 'challenge_expires_at',
             'v2_touch', 'v2_block_delete', 'admin_purge_account', 'credit_affiliate_commission', 'sync_affiliate_commissions') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- 3. Append-only guard for audit tables.
create or replace function public.v2_append_only() returns trigger language plpgsql as $$
begin raise exception 'Audit records cannot be changed or deleted.' using errcode = '42501'; end $$;
revoke all on function public.v2_append_only() from public, anon, authenticated;

-- 4. Legacy payment reconciliation log. Payments are never modified or assigned by this workflow.
create table if not exists public.v2_payment_reconciliation (
  id bigserial primary key,
  payment_id uuid not null references public.payments(id),
  action text not null check (action in ('note', 'evidence_requested', 'bank_confirmed', 'not_received', 'customer_proposed')),
  prior_state text not null,
  new_state text not null check (new_state in ('unreconciled', 'evidence_requested', 'bank_confirmed', 'not_received')),
  evidence_ref text check (char_length(evidence_ref) <= 200),
  note text not null check (char_length(note) between 5 and 1000),
  proposed_user_id uuid,
  admin_id uuid not null,
  created_at timestamptz not null default now()
);
alter table public.v2_payment_reconciliation enable row level security;
revoke all on public.v2_payment_reconciliation from anon, authenticated;
grant select on public.v2_payment_reconciliation to authenticated;
drop policy if exists v2_recon_admin_read on public.v2_payment_reconciliation;
create policy v2_recon_admin_read on public.v2_payment_reconciliation for select to authenticated using (public.v2_is_admin());
drop trigger if exists v2_recon_append_only on public.v2_payment_reconciliation;
create trigger v2_recon_append_only before update or delete on public.v2_payment_reconciliation
  for each row execute function public.v2_append_only();

-- 5. Admin access log (customer lookups) and profile change audit.
create table if not exists public.v2_admin_access_log (
  id bigserial primary key,
  admin_id uuid not null,
  action text not null,
  target_user_id uuid,
  target_ref text,
  reason text not null check (char_length(reason) between 5 and 500),
  created_at timestamptz not null default now()
);
create table if not exists public.v2_profile_audit (
  id bigserial primary key,
  profile_id uuid not null,
  changed_fields text[] not null,
  old_values jsonb not null,
  new_values jsonb not null,
  db_role text not null,
  actor uuid,
  created_at timestamptz not null default now()
);
do $$ declare t text; begin
  foreach t in array array['v2_admin_access_log', 'v2_profile_audit'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.v2_is_admin())', t || '_admin_read', t);
    execute format('drop trigger if exists %I on public.%I', t || '_append_only', t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.v2_append_only()', t || '_append_only', t);
  end loop;
end $$;

create or replace function public.v2_audit_profile_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare f text; changed text[] := '{}'; o jsonb := '{}'; n jsonb := '{}'; jo jsonb := to_jsonb(old); jn jsonb := to_jsonb(new);
begin
  foreach f in array array['is_admin', 'is_sub_admin', 'is_banned', 'payout_locked', 'email', 'full_name', 'phone', 'pan', 'upi_id'] loop
    if jo -> f is distinct from jn -> f then
      changed := changed || f;
      -- Personal fields are recorded as changed without storing their values.
      if f in ('phone', 'pan', 'upi_id') then o := o || jsonb_build_object(f, 'redacted'); n := n || jsonb_build_object(f, 'redacted');
      else o := o || jsonb_build_object(f, jo -> f); n := n || jsonb_build_object(f, jn -> f); end if;
    end if;
  end loop;
  if cardinality(changed) > 0 then
    insert into public.v2_profile_audit (profile_id, changed_fields, old_values, new_values, db_role, actor)
    values (new.id, changed, o, n, current_setting('role', true) || '/' || session_user, auth.uid());
  end if;
  return new;
end $$;
revoke all on function public.v2_audit_profile_change() from public, anon, authenticated;
drop trigger if exists v2_profiles_change_audit on public.profiles;
create trigger v2_profiles_change_audit after update on public.profiles
  for each row execute function public.v2_audit_profile_change();

-- 6. Admin RPCs. Owner admins only (profiles.is_admin), never sub-admins or the email allowlist.
create or replace function public.v2_mask(v text, keep int default 4) returns text language sql immutable as $$
  select case when v is null or v = '' then null when char_length(v) <= keep then repeat('•', char_length(v))
              else repeat('•', least(char_length(v) - keep, 6)) || right(v, keep) end $$;
create or replace function public.v2_mask_email(v text) returns text language sql immutable as $$
  select case when v is null or position('@' in v) = 0 then null
              else left(v, 2) || '•••@' || split_part(v, '@', 2) end $$;

create or replace function public.v2_admin_unlinked_payments() returns table (
  id uuid, created_at timestamptz, amount numeric, status text, provider text, level int, payment_type text,
  buyer_name text, buyer_email_masked text, buyer_phone_masked text, utr_masked text, gateway_ref_present boolean,
  admin_note text, recon_state text, recon_events int, last_reviewed_at timestamptz
) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.v2_is_admin() then raise exception 'Admin access required.' using errcode = '42501'; end if;
  return query
  select p.id, p.created_at, p.amount, p.status, p.provider, p.level, p.payment_type,
         p.buyer_name, public.v2_mask_email(p.buyer_email), public.v2_mask(p.buyer_phone), public.v2_mask(p.upi_utr),
         coalesce(p.razorpay_payment_id, p.cashfree_payment_id, p.payu_mihpayid) is not null,
         p.admin_note,
         coalesce((select r.new_state from public.v2_payment_reconciliation r where r.payment_id = p.id order by r.id desc limit 1), 'unreconciled'),
         (select count(*)::int from public.v2_payment_reconciliation r where r.payment_id = p.id),
         (select max(r.created_at) from public.v2_payment_reconciliation r where r.payment_id = p.id)
  from public.payments p where p.user_id is null order by p.created_at;
end $$;

create or replace function public.v2_admin_reconcile(p_payment_id uuid, p_action text, p_note text,
  p_evidence_ref text default null, p_proposed_email text default null, p_confirm text default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare prior text; nxt text; pid uuid; rid bigint;
begin
  if not public.v2_is_admin() then raise exception 'Admin access required.' using errcode = '42501'; end if;
  if not exists (select 1 from public.payments where id = p_payment_id and user_id is null) then
    raise exception 'Only unlinked legacy payments can be reconciled here.'; end if;
  if char_length(coalesce(trim(p_note), '')) < 5 then raise exception 'A note of at least 5 characters is required.'; end if;
  prior := coalesce((select new_state from public.v2_payment_reconciliation where payment_id = p_payment_id order by id desc limit 1), 'unreconciled');
  nxt := case p_action when 'evidence_requested' then 'evidence_requested' when 'bank_confirmed' then 'bank_confirmed'
                       when 'not_received' then 'not_received' when 'note' then prior when 'customer_proposed' then prior end;
  if nxt is null then raise exception 'Unknown action.'; end if;
  if p_action in ('bank_confirmed', 'not_received', 'customer_proposed') and coalesce(p_confirm, '') <> 'CONFIRM' then
    raise exception 'Type CONFIRM to record this decision.'; end if;
  if p_action = 'bank_confirmed' and char_length(coalesce(trim(p_evidence_ref), '')) < 4 then
    raise exception 'A bank statement reference is required to record funds as received.'; end if;
  if p_action = 'customer_proposed' then
    select id into pid from public.profiles where lower(email) = lower(trim(coalesce(p_proposed_email, '')));
    if pid is null then raise exception 'No customer profile has that email.'; end if;
  end if;
  insert into public.v2_payment_reconciliation (payment_id, action, prior_state, new_state, evidence_ref, note, proposed_user_id, admin_id)
  values (p_payment_id, p_action, prior, nxt, nullif(trim(p_evidence_ref), ''), trim(p_note), pid, auth.uid()) returning id into rid;
  return rid;
end $$;

create or replace function public.v2_admin_customer_lookup(p_email text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare pr public.profiles; res jsonb;
begin
  if not public.v2_is_admin() then raise exception 'Admin access required.' using errcode = '42501'; end if;
  if char_length(coalesce(trim(p_reason), '')) < 5 then raise exception 'A reason of at least 5 characters is required.'; end if;
  select * into pr from public.profiles where lower(email) = lower(trim(coalesce(p_email, '')));
  insert into public.v2_admin_access_log (admin_id, action, target_user_id, target_ref, reason)
  values (auth.uid(), 'customer_lookup', pr.id, public.v2_mask_email(lower(trim(p_email))), trim(p_reason));
  if pr.id is null then return null; end if;
  select jsonb_build_object(
    'profile', jsonb_build_object('id', pr.id, 'full_name', pr.full_name, 'email', pr.email, 'phone', public.v2_mask(pr.phone),
      'pan', public.v2_mask(pr.pan), 'upi_id', public.v2_mask(pr.upi_id), 'is_banned', pr.is_banned, 'payout_locked', pr.payout_locked,
      'created_at', pr.created_at),
    'accounts', coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at) from public.accounts a where a.user_id = pr.id), '[]'),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'created_at', p.created_at, 'amount', p.amount, 'status', p.status,
      'provider', p.provider, 'level', p.level, 'utr', public.v2_mask(p.upi_utr)) order by p.created_at) from public.payments p where p.user_id = pr.id), '[]'),
    'payouts', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'account_id', o.account_id, 'payout_amount', o.payout_amount,
      'status', o.status, 'requested_at', o.requested_at, 'processed_at', o.processed_at, 'utr', public.v2_mask(o.utr), 'admin_note', o.admin_note)
      order by o.requested_at) from public.payouts o where o.user_id = pr.id), '[]'),
    'claims', coalesce((select jsonb_agg(to_jsonb(c) order by c.created_at) from public.v2_legacy_claims c where c.user_id = pr.id), '[]')
  ) into res;
  return res;
end $$;

revoke all on function public.v2_mask(text, int), public.v2_mask_email(text) from public, anon, authenticated;
revoke all on function public.v2_admin_unlinked_payments(), public.v2_admin_reconcile(uuid, text, text, text, text, text),
  public.v2_admin_customer_lookup(text, text) from public, anon;
grant execute on function public.v2_admin_unlinked_payments(), public.v2_admin_reconcile(uuid, text, text, text, text, text),
  public.v2_admin_customer_lookup(text, text) to authenticated;
