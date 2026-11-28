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

-- Holidays added inside an open challenge window push its deadline out. The deadline is
-- recomputed from the start time (accounts are created when the window starts), so bulk
-- imports and purchases made after 09:15 on the holiday are counted exactly once.
create or replace function public.market_holiday_extend_challenges()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update accounts a
  set expires_at = public.challenge_expires_at(a.created_at, greatest(1, floor(coalesce(l.challenge_days, 5))::int))
  from level_config l
  where l.level = a.level
    and a.phase = 'challenge' and a.status = 'active'
    and a.expires_at > now()
    and exists (
      select 1 from new_holidays h
      where h.day between (a.created_at at time zone 'Asia/Kolkata')::date
                      and (a.expires_at at time zone 'Asia/Kolkata')::date
    )
    and public.challenge_expires_at(a.created_at, greatest(1, floor(coalesce(l.challenge_days, 5))::int)) > a.expires_at;
  return null;
end;
$$;
revoke all on function public.market_holiday_extend_challenges() from public, anon, authenticated;

drop trigger if exists market_holiday_extend_challenges on public.market_holidays;
create trigger market_holiday_extend_challenges
after insert on public.market_holidays
referencing new table as new_holidays
for each statement execute function public.market_holiday_extend_challenges();
