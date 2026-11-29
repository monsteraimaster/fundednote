import { v2Disabled } from "../_shared/v2-guard.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { fulfillPaidOrder } from "./_shared/fulfill-payment.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "admin-action"); if (__off) return __off;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = await req.json();
    const jwt = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: { user }, error: userErr } = await admin.auth.getUser(jwt);
    if (userErr || !user) return json({ error: "Login required" }, 401);
    const { data: prof } = await admin.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
    const email = String(user.email || "").toLowerCase();
    const allow = (Deno.env.get("ADMIN_EMAILS") || "jaidcrack3@gmail.com,jaidulrk4rapper@gmail.com").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (!prof?.is_admin && !allow.includes(email)) return json({ error: "Admin access required" }, 403);

    // Thin edge shim: prefer Postgres RPCs. Kept so edge fallback is not a dead stub.
    if (body?.action === "approve_manual_payment") {
      const { data, error } = await admin.rpc("admin_approve_manual_payment", { p_payment_id: body.payment_id, p_utr: body.utr || null });
      if (error) return json({ error: error.message }, 500);
      if (data?.error) return json({ error: data.error }, 400);
      return json(data);
    }
    if (body?.action === "reject_manual_payment") {
      const { data, error } = await admin.rpc("admin_reject_manual_payment", { p_payment_id: body.payment_id, p_note: body.note || body.reason || null });
      if (error) return json({ error: error.message }, 500);
      if (data?.error) return json({ error: data.error }, 400);
      return json(data);
    }
    if (body?.action === "resolve_flag") {
      const { data, error } = await admin.rpc("admin_resolve_flag", { p_flag_id: body.flag_id, p_flag_status: body.flag_status });
      if (error) return json({ error: error.message }, 500);
      if (data?.error) return json({ error: data.error }, 400);
      return json(data);
    }
    if (body?.action === "scan_hedges") {
      const { data, error } = await admin.rpc("admin_scan_hedges");
      if (error) return json({ error: error.message }, 500);
      if (data?.error) return json({ error: data.error }, 400);
      return json(data);
    }
    if (String(body?.action || "").startsWith("cms_")) {
      const { data, error } = await admin.rpc("admin_cms", { p_action: body.action, p_payload: body });
      if (error) return json({ error: error.message }, 500);
      if (data?.error) return json({ error: data.error }, 400);
      return json(data);
    }
    if (body?.action === "reject_payout") {
      const { data, error } = await admin.rpc("admin_reject_payout", { p_payout_id: body.payout_id, p_note: body.note || null });
      if (error) return json({ error: error.message }, 500);
      if (data?.error) return json({ error: data.error }, 400);
      return json(data);
    }

    const { data, error } = await admin.rpc("admin_run", { p_action: body.action, p_payload: body });
    if (error) return json({ error: error.message }, 500);
    if (data?.error) return json({ error: data.error }, 400);
    return json(data ?? { ok: true });
  } catch (e) {
    console.error(e);
    return json({ error: "Server error: " + (e?.message || String(e)) }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
