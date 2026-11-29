import { v2Disabled } from "../_shared/v2-guard.ts";
/**
 * update-position — set SL / target on an open position (JWT ownership check).
 */
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "update-position"); if (__off) return __off;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json().catch(() => ({}));
    const position_id = String(body.position_id || "");
    if (!position_id) return json({ error: "position_id required" }, 400);

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace("Bearer ", "");
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );
    const { data: { user }, error: uErr } = await admin.auth.getUser(jwt);
    if (uErr || !user) return json({ error: "Login required" }, 401);

    const { data: pos } = await admin.from("positions")
      .select("*").eq("id", position_id).eq("is_open", true).maybeSingle();
    if (!pos) return json({ error: "Open position nahi mili" }, 404);

    const { data: acct } = await admin.from("accounts")
      .select("id").eq("id", pos.account_id).eq("user_id", user.id).maybeSingle();
    if (!acct) return json({ error: "Account nahi mila" }, 404);

    const { data: px } = await admin.from("live_prices")
      .select("ltp").eq("instrument_id", pos.instrument_id).maybeSingle();
    const ltp = Number(px?.ltp ?? pos.avg_entry);

    const patch: Record<string, number | null> = {};
    if (Object.prototype.hasOwnProperty.call(body, "sl_price")) {
      const sl = body.sl_price == null || body.sl_price === "" ? 0 : Number(body.sl_price);
      if (!Number.isFinite(sl) || sl < 0) return json({ error: "Invalid SL" }, 400);
      if (sl > 0 && sl >= ltp) return json({ error: `SL (${sl}) LTP (${ltp}) se neeche hona chahiye` }, 400);
      patch.sl_price = sl;
    }
    if (Object.prototype.hasOwnProperty.call(body, "target_price")) {
      const tp = body.target_price == null || body.target_price === "" ? null : Number(body.target_price);
      if (tp != null && (!Number.isFinite(tp) || tp <= 0)) return json({ error: "Invalid target" }, 400);
      if (tp != null && tp <= ltp) return json({ error: `Target (${tp}) LTP (${ltp}) se upar hona chahiye` }, 400);
      patch.target_price = tp;
    }
    if (!Object.keys(patch).length) return json({ error: "Nothing to update" }, 400);

    const { data: updated, error } = await admin.from("positions")
      .update(patch)
      .eq("id", position_id)
      .select("id, account_id, instrument_id, lots, avg_entry, sl_price, target_price, is_open, opened_at")
      .single();
    if (error) return json({ error: error.message }, 500);

    return json({ ok: true, position: updated, ltp });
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
