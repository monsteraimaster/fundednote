import { v2Disabled } from "../_shared/v2-guard.ts";
// check-payment-status
import { createClient } from "npm:@supabase/supabase-js@2";
const corsHeaders = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
Deno.serve(async (req) => {
  const __off = v2Disabled(req, "check-payment-status"); if (__off) return __off;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = await req.json();
    const paymentId = String(body.payment_id || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    if (!paymentId || !email) return json({ error: "payment_id and email required" }, 400);
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: pay, error } = await supabase.from("payments").select("id, status, buyer_email, level, amount, provider, payment_type").eq("id", paymentId).maybeSingle();
    if (error || !pay) return json({ error: "Lookup failed" }, error ? 500 : 404);
    if (String(pay.buyer_email || "").toLowerCase() !== email) return json({ error: "Email does not match this order" }, 403);
    const status = String(pay.status || "");
    const siteUrl = (Deno.env.get("SITE_URL") ?? "https://fundednote.in").replace(/\/$/, "");
    const isAffiliate = pay.payment_type === "affiliate_signup" || Number(pay.level) === 0;
    if (status === "paid" || status === "paid_limit_exceeded") {
      if (isAffiliate) return json({ ok: true, status: "paid", redirect: `${siteUrl}/affiliate?paid=1`, message: "Partner fee confirmed! Admin will review your application within 24h." });
      return json({ ok: true, status: status === "paid_limit_exceeded" ? "limit" : "paid", redirect: status === "paid_limit_exceeded" ? `${siteUrl}/dashboard?pay=limit` : `${siteUrl}/dashboard?paid=1`, message: status === "paid_limit_exceeded" ? "Account limit reached." : "Payment confirmed. Your challenge is ready." });
    }
    if (status === "rejected") return json({ ok: true, status: "rejected", message: "Payment could not be verified." });
    if (status === "awaiting_review" || status === "created") return json({ ok: true, status: "awaiting_review", message: isAffiliate ? "Waiting for partner fee confirmation." : "Waiting for confirmation." });
    return json({ ok: true, status, message: `Payment status: ${status}` });
  } catch (e) { console.error(e); return json({ error: "Server error" }, 500); }
});
function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } }); }