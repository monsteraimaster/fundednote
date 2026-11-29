import { v2Disabled } from "../_shared/v2-guard.ts";
/**
 * get-positions — open (and optional closed) positions for an account.
 * Uses service role after JWT ownership check so RLS cannot hide fills.
 */
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "get-positions"); if (__off) return __off;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));
    const account_id = String(body.account_id || "");
    const include_closed = !!body.include_closed;
    if (!account_id) return json({ error: "account_id required" }, 400);

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace("Bearer ", "");
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );
    const { data: { user }, error: uErr } = await admin.auth.getUser(jwt);
    if (uErr || !user) return json({ error: "Login required" }, 401);

    const { data: acct } = await admin.from("accounts")
      .select("id").eq("id", account_id).eq("user_id", user.id).maybeSingle();
    if (!acct) return json({ error: "Account nahi mila" }, 404);

    const { data: open, error: openErr } = await admin.from("positions")
      .select("id, account_id, instrument_id, lots, avg_entry, sl_price, target_price, is_open, opened_at, exit_price, realized_pnl")
      .eq("account_id", account_id)
      .eq("is_open", true)
      .order("opened_at", { ascending: false });
    if (openErr) return json({ error: openErr.message }, 500);

    let closed: unknown[] = [];
    if (include_closed) {
      const { data: c, error: cErr } = await admin.from("positions")
        .select("id, account_id, instrument_id, lots, avg_entry, sl_price, target_price, is_open, opened_at, exit_price, realized_pnl, closed_at, exit_reason")
        .eq("account_id", account_id)
        .eq("is_open", false)
        .order("opened_at", { ascending: false })
        .limit(40);
      if (cErr) return json({ error: cErr.message }, 500);
      closed = c || [];
    }

    return json({ ok: true, open: open || [], closed, ts: Date.now() });
  } catch (e) {
    console.error(e);
    return json({ error: "Server error: " + (e as Error).message }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
