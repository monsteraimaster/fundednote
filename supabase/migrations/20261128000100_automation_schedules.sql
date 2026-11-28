-- Funded Note automation: watchdog alerts, daily digest, cron history cleanup.
-- Existing live jobs (fn-monitor-a/b/c, fn-daily, fn-dhan-renew) are left untouched.
-- Re-running is safe: cron.schedule() with an existing job name replaces it.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Watchdog alert dedupe (one email per issue per ALERT_REPEAT_HOURS)
create table if not exists public.alert_state (
  key text primary key,
  last_sent timestamptz not null default now()
);
alter table public.alert_state enable row level security;

-- Vault values used by call_edge_function. cron_secret is copied from the existing fn-daily job
-- (same value as the CRON_SECRET function secret), so no secret is written in this file.
do $$
declare
  v_secret text;
begin
  if not exists (select 1 from vault.secrets where name = 'project_url') then
    perform vault.create_secret('https://domljajbuqudirpwgdrb.supabase.co', 'project_url');
  end if;
  if not exists (select 1 from vault.secrets where name = 'cron_secret') then
    select substring(command from '"x-cron-secret"\s*:\s*"([^"]+)"') into v_secret
      from cron.job where command ilike '%x-cron-secret%' order by jobid limit 1;
    if v_secret is null then
      raise exception 'cron_secret not in Vault and no existing job to copy it from: run select vault.create_secret(''<CRON_SECRET>'', ''cron_secret'');';
    end if;
    perform vault.create_secret(v_secret, 'cron_secret');
  end if;
end $$;

-- Helper: POST to an edge function with the cron secret
create or replace function public.call_edge_function(fn text, payload jsonb default '{}'::jsonb)
returns bigint
language sql
security definer
set search_path = public
as $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/' || fn,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    body := payload,
    timeout_milliseconds := 55000
  );
$$;
revoke all on function public.call_edge_function(text, jsonb) from public, anon, authenticated;

-- Times are UTC (IST = UTC + 5:30)
-- Every 15 min: watchdog (alerts + idempotent paid-order recovery; never moves money)
select cron.schedule('fn-cron-watchdog', '*/15 * * * *', $$ select public.call_edge_function('cron-watchdog') $$);
-- 20:00 IST daily: summary email
select cron.schedule('fn-daily-digest', '30 14 * * *', $$ select public.call_edge_function('cron-watchdog', '{"mode":"digest"}'::jsonb) $$);
-- Keep pg_cron / pg_net history small
select cron.schedule('fn-cron-cleanup', '0 0 * * *', $$
  delete from cron.job_run_details where end_time < now() - interval '3 days';
  delete from net._http_response where created < now() - interval '1 day';
$$);
