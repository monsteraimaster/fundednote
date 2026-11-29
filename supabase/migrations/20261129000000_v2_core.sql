-- FundedNote V2 core schema. ADDITIVE ONLY: no legacy table is altered or dropped.
-- NOT applied to production. Apply only after owner approval.

create or replace function public.v2_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;
revoke all on function public.v2_is_admin() from public;
grant execute on function public.v2_is_admin() to authenticated;

create or replace function public.v2_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- ---------- Opportunity directory ----------
create table if not exists public.v2_opportunities (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null check (slug ~ '^[a-z0-9-]{3,80}$'),
  name text not null check (char_length(name) <= 200),
  provider text not null check (char_length(provider) <= 200),
  type text not null check (type in ('grant','loan','credit_guarantee','equity','subsidy','incubation','tax_benefit')),
  summary text not null check (char_length(summary) <= 1200),
  eligibility text not null default '' check (char_length(eligibility) <= 2000),
  amount_min bigint, amount_max bigint,
  stages text[] not null default '{}', sectors text[] not null default '{}',
  states text[] not null default '{}', founder_tags text[] not null default '{}',
  source_url text not null check (source_url ~ '^https://'),
  verification_status text not null default 'unverified' check (verification_status in ('unverified','verified','outdated')),
  verified_at timestamptz, verified_by uuid references auth.users(id),
  is_published boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (verification_status <> 'verified' or (verified_at is not null and verified_by is not null))
);
drop trigger if exists v2_opportunities_touch on public.v2_opportunities;
create trigger v2_opportunities_touch before update on public.v2_opportunities for each row execute function public.v2_touch();
alter table public.v2_opportunities enable row level security;
drop policy if exists v2_opp_read on public.v2_opportunities;
create policy v2_opp_read on public.v2_opportunities for select using (is_published or public.v2_is_admin());
drop policy if exists v2_opp_admin on public.v2_opportunities;
create policy v2_opp_admin on public.v2_opportunities for all to authenticated using (public.v2_is_admin()) with check (public.v2_is_admin());

-- ---------- Per-user data ----------
create table if not exists public.v2_business_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb check (pg_column_size(data) < 32768),
  updated_at timestamptz not null default now()
);
create table if not exists public.v2_documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('plan','deck','template')),
  title text not null check (char_length(title) <= 200),
  content jsonb not null check (pg_column_size(content) < 262144),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists v2_documents_user on public.v2_documents(user_id, created_at desc);
create table if not exists public.v2_saved_opportunities (
  user_id uuid not null references auth.users(id) on delete cascade,
  opportunity_id uuid not null references public.v2_opportunities(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, opportunity_id)
);
create table if not exists public.v2_privacy_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  product_emails boolean not null default false,
  usage_analytics boolean not null default false,
  updated_at timestamptz not null default now()
);
create table if not exists public.v2_data_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('export','delete_v2_data')),
  status text not null default 'open' check (status in ('open','done','rejected')),
  created_at timestamptz not null default now()
);
do $$ declare t text; begin
  foreach t in array array['v2_business_profiles','v2_documents','v2_saved_opportunities','v2_privacy_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner', t);
    execute format('create policy %I on public.%I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t || '_owner', t);
  end loop;
end $$;
alter table public.v2_data_requests enable row level security;
drop policy if exists v2_dr_owner_read on public.v2_data_requests;
create policy v2_dr_owner_read on public.v2_data_requests for select to authenticated using (user_id = auth.uid() or public.v2_is_admin());
drop policy if exists v2_dr_owner_insert on public.v2_data_requests;
create policy v2_dr_owner_insert on public.v2_data_requests for insert to authenticated with check (user_id = auth.uid() and status = 'open');
drop policy if exists v2_dr_admin_update on public.v2_data_requests;
create policy v2_dr_admin_update on public.v2_data_requests for update to authenticated using (public.v2_is_admin()) with check (public.v2_is_admin());

-- ---------- Plans and MOCK subscriptions ----------
create table if not exists public.v2_plans (
  id text primary key check (id ~ '^[a-z0-9_]{2,40}$'),
  name text not null, price_inr integer not null check (price_inr >= 0),
  period text not null default 'month' check (period in ('month','year')),
  limits jsonb not null default '{}'::jsonb,
  is_active boolean not null default true, sort integer not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.v2_plans enable row level security;
drop policy if exists v2_plans_read on public.v2_plans;
create policy v2_plans_read on public.v2_plans for select using (is_active or public.v2_is_admin());
drop policy if exists v2_plans_admin on public.v2_plans;
create policy v2_plans_admin on public.v2_plans for all to authenticated using (public.v2_is_admin()) with check (public.v2_is_admin());

-- is_mock is forced true: no real payment path exists. Before real payments are enabled,
-- replace the owner write policy with a server-side (webhook) writer.
create table if not exists public.v2_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan_id text not null references public.v2_plans(id),
  status text not null default 'active' check (status in ('active','cancelled')),
  is_mock boolean not null default true check (is_mock),
  started_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table public.v2_subscriptions enable row level security;
drop policy if exists v2_subs_owner on public.v2_subscriptions;
create policy v2_subs_owner on public.v2_subscriptions for all to authenticated
  using (user_id = auth.uid() or public.v2_is_admin()) with check (user_id = auth.uid() and is_mock);

-- ---------- Legacy (pre-V2) settlement claims ----------
create table if not exists public.v2_legacy_claims (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  account_ref text check (char_length(account_ref) <= 80),
  amount_claimed numeric(14,2) check (amount_claimed >= 0),
  details text not null check (char_length(details) between 10 and 2000),
  status text not null default 'open' check (status in ('open','in_review','settled','rejected')),
  admin_note text, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table public.v2_legacy_claims enable row level security;
drop policy if exists v2_claims_read on public.v2_legacy_claims;
create policy v2_claims_read on public.v2_legacy_claims for select to authenticated using (user_id = auth.uid() or public.v2_is_admin());
drop policy if exists v2_claims_insert on public.v2_legacy_claims;
create policy v2_claims_insert on public.v2_legacy_claims for insert to authenticated with check (user_id = auth.uid() and status = 'open' and admin_note is null);
drop policy if exists v2_claims_admin on public.v2_legacy_claims;
create policy v2_claims_admin on public.v2_legacy_claims for update to authenticated using (public.v2_is_admin()) with check (public.v2_is_admin());

-- ---------- Error monitoring ----------
create table if not exists public.v2_error_log (
  id bigint generated always as identity primary key,
  user_id uuid, message text not null check (char_length(message) <= 500),
  context jsonb not null default '{}'::jsonb check (pg_column_size(context) < 4096),
  url text check (char_length(url) <= 300), created_at timestamptz not null default now()
);
alter table public.v2_error_log enable row level security;
drop policy if exists v2_err_insert on public.v2_error_log;
create policy v2_err_insert on public.v2_error_log for insert to anon, authenticated with check (user_id is null or user_id = auth.uid());
drop policy if exists v2_err_admin_read on public.v2_error_log;
create policy v2_err_admin_read on public.v2_error_log for select to authenticated using (public.v2_is_admin());

-- ---------- Preserve historical financial records ----------
-- Block DELETE on legacy financial tables (rows stay readable to their owners under existing RLS).
create or replace function public.v2_block_delete() returns trigger language plpgsql as $$
begin raise exception 'Historical financial records cannot be deleted (%).', tg_table_name; end $$;
do $$ declare t text; begin
  foreach t in array array['accounts','payments','payouts','orders','positions','daily_stats','affiliate_commissions','audit_log'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists v2_no_delete on public.%I', t);
      execute format('create trigger v2_no_delete before delete on public.%I for each row execute function public.v2_block_delete()', t);
    end if;
  end loop;
end $$;

insert into public.v2_plans (id, name, price_inr, period, limits, sort) values
  ('free','Free',0,'month','{"documents":2,"saved":5,"exports":true,"deck":false}',0),
  ('pro','Pro',499,'month','{"documents":25,"saved":100,"exports":true,"deck":true}',1),
  ('business','Business',1499,'month','{"documents":200,"saved":1000,"exports":true,"deck":true}',2)
on conflict (id) do nothing;
