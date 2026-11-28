import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

// Challenge window counts NSE trading days (see public.challenge_expires_at), not calendar days.
export async function challengeExpiresAt(supabase: SupabaseClient, challengeDays: unknown): Promise<string> {
  const days = Math.max(1, Math.floor(Number(challengeDays) || 5));
  const { data, error } = await supabase.rpc("challenge_expires_at", {
    p_start: new Date().toISOString(),
    p_days: days,
  });
  if (error || !data) {
    console.warn("challenge_expires_at failed, using calendar-day fallback:", error);
    return new Date(Date.now() + (days + 2) * 86400000).toISOString();
  }
  return new Date(data as string).toISOString();
}
