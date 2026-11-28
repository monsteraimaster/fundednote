import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

// Challenge window counts NSE trading days (see public.challenge_expires_at), not calendar days.
export async function challengeExpiresAt(supabase: SupabaseClient, challengeDays: unknown): Promise<string> {
  const days = Math.max(1, Math.floor(Number(challengeDays) || 5));
  const { data, error } = await supabase.rpc("challenge_expires_at", {
    p_start: new Date().toISOString(),
    p_days: days,
  });
  if (error || !data) {
    console.warn("challenge_expires_at failed, using weekday fallback (no holidays):", error);
    return weekdayExpiry(Date.now(), days);
  }
  return new Date(data as string).toISOString();
}

// Same rule as the SQL function, minus market_holidays: start next weekday if past 09:15 IST, end 15:30 IST.
const IST_MS = 330 * 60000;
const DAY_MS = 86400000;
function weekdayExpiry(nowMs: number, days: number): string {
  const local = new Date(nowMs + IST_MS);
  let d = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  if (local.getUTCHours() * 60 + local.getUTCMinutes() >= 9 * 60 + 15) d += DAY_MS;
  let remaining = days;
  for (;;) {
    const dow = new Date(d).getUTCDay();
    if (dow >= 1 && dow <= 5 && --remaining === 0) break;
    d += DAY_MS;
  }
  return new Date(d + (15 * 60 + 30) * 60000 - IST_MS).toISOString();
}
