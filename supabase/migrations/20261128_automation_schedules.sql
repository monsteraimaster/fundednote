-- Funded Note automation: all scheduled jobs in one place (run in Supabase SQL Editor).
--
-- Prereq (once): store the two values the jobs need in Vault —
--   select vault.create_secret('https://domljajbuqudirpwgdrb.supabase.co', 'project_url');
--   select vault.create_secret('<same value as CRON_SECRET function secret>', 'cron_secret');
--
-- Re-running this file is safe: cron.schedule() with an existing job name replaces it.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Watchdog alert dedupe (one email per issue per ALERT_REPEAT_HOURS)
create table if not exists public.alert_state (
  key text primary key,
  last_sent timestamptz not null default now()
);
alter table public.alert_state enable row level security;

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

-- Remove older hand-made schedules for the same functions so nothing runs twice
select cron.unschedule(jobid)
  from cron.job
 where jobname not like 'fn-%'
   and (command ilike '%/functions/v1/cron-monitor%'
     or command ilike '%/functions/v1/cron-daily%'
     or command ilike '%/functions/v1/dhan-renew-token%'
     or command ilike '%/functions/v1/cron-watchdog%');

-- Times are UTC (IST = UTC + 5:30)
-- Every minute, Mon–Fri 08:30–16:29 IST (covers market hours + 15:20 square-off)
select cron.schedule('fn-cron-monitor',  '* 3-10 * * 1-5', $$ select public.call_edge_function('cron-monitor') $$);
-- 08:50 IST Mon–Fri: daily reset + expiry pass/fail
select cron.schedule('fn-cron-daily',    '20 3 * * 1-5',   $$ select public.call_edge_function('cron-daily') $$);
-- Every 12h: Dhan token renew
select cron.schedule('fn-dhan-renew',    '0 */12 * * *',   $$ select public.call_edge_function('dhan-renew-token') $$);
-- Every 15 min: watchdog (alerts + paid-order auto-recovery)
select cron.schedule('fn-cron-watchdog', '*/15 * * * *',   $$ select public.call_edge_function('cron-watchdog') $$);
-- 20:00 IST daily: summary email
select cron.schedule('fn-daily-digest',  '30 14 * * *',    $$ select public.call_edge_function('cron-watchdog', '{"mode":"digest"}'::jsonb) $$);

-- Keep pg_cron / pg_net history small
select cron.schedule('fn-cron-cleanup', '0 0 * * *', $$
  delete from cron.job_run_details where end_time < now() - interval '3 days';
  delete from net._http_response where created < now() - interval '1 day';
$$);
