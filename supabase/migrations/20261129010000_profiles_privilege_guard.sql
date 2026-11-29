-- Security fix: customers could set is_admin / is_sub_admin / is_banned / payout_locked on their own profile row.
-- Additive and idempotent. Rollback: see docs/SECURITY_REMEDIATION.md.

create or replace function public.v2_guard_profile_privileges() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  -- Only direct API calls run as anon/authenticated. The service role and the gated admin RPCs
  -- (security definer, each checks ops_auth_gate / is_admin first) run as other roles and are trusted.
  if current_user not in ('anon', 'authenticated') then return new; end if;
  if tg_op = 'INSERT' then
    if coalesce(new.is_admin, false) or coalesce(new.is_sub_admin, false) or coalesce(new.is_banned, false)
       or coalesce(new.payout_locked, false) or new.id is distinct from auth.uid() then
      raise exception 'Not allowed to set protected profile fields.' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.id is distinct from old.id or new.created_at is distinct from old.created_at
     or new.email is distinct from old.email
     or new.is_admin is distinct from old.is_admin or new.is_sub_admin is distinct from old.is_sub_admin
     or new.is_banned is distinct from old.is_banned or new.payout_locked is distinct from old.payout_locked then
    raise exception 'Not allowed to change protected profile fields.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.v2_guard_profile_privileges() from public, anon, authenticated;

drop trigger if exists v2_profiles_privilege_guard on public.profiles;
create trigger v2_profiles_privilege_guard before insert or update on public.profiles
  for each row execute function public.v2_guard_profile_privileges();

-- Row policy: a user may only update their own row and may not move it to another id.
drop policy if exists "update own profile" on public.profiles;
create policy "update own profile" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- Column level: the API roles can only write the personal fields.
revoke insert, update, delete, truncate, references, trigger on public.profiles from anon, authenticated;
grant update (full_name, phone, pan, upi_id) on public.profiles to authenticated;

-- Admin and money-moving RPCs: not callable without login; internal helpers not callable from the API at all.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and (p.proname like 'admin\_%' or p.proname like 'ops\_auth\_%'
             or p.proname in ('affiliate_request_payout', 'credit_affiliate_commission', 'sync_affiliate_commissions'))
  loop
    execute format('revoke all on function %s from public, anon', f.sig);
    if f.proname in ('admin_purge_account', 'credit_affiliate_commission', 'sync_affiliate_commissions') then
      execute format('revoke all on function %s from authenticated', f.sig);
    else
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;
