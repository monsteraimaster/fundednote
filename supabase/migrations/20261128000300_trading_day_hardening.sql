-- Cap trading-day count (one year) so direct RPC calls cannot request unbounded work.
create or replace function public.challenge_expires_at(p_start timestamptz, p_days int)
returns timestamptz
language plpgsql
stable
set search_path = public
as $$
declare
  local_ts timestamp := p_start at time zone 'Asia/Kolkata';
  d date := local_ts::date;
  remaining int := least(366, greatest(1, coalesce(p_days, 5)));
begin
  if local_ts::time >= time '09:15' then
    d := d + 1;
  end if;
  loop
    if extract(isodow from d) < 6 and not exists (select 1 from market_holidays h where h.day = d) then
      remaining := remaining - 1;
      exit when remaining = 0;
    end if;
    d := d + 1;
  end loop;
  return (d + time '15:30') at time zone 'Asia/Kolkata';
end;
$$;

-- A holiday added inside an open challenge window pushes its deadline one trading day later.
create or replace function public.market_holiday_extend_challenges()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if extract(isodow from new.day) >= 6 or new.day < (now() at time zone 'Asia/Kolkata')::date then
    return new;
  end if;
  update accounts a
  set expires_at = public.challenge_expires_at(a.expires_at, 1)
  where a.phase = 'challenge' and a.status = 'active'
    and a.expires_at > now()
    and (a.created_at at time zone 'Asia/Kolkata')::date <= new.day
    and (a.expires_at at time zone 'Asia/Kolkata')::date >= new.day;
  return new;
end;
$$;
revoke all on function public.market_holiday_extend_challenges() from public, anon, authenticated;

drop trigger if exists market_holiday_extend_challenges on public.market_holidays;
create trigger market_holiday_extend_challenges
after insert on public.market_holidays
for each row execute function public.market_holiday_extend_challenges();
