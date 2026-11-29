import { v2Disabled } from "../_shared/v2-guard.ts";
// ============================================================
// FUNDED NOTE — submit-utr
// Customer submits UPI UTR after paying via QR / UPI Intent
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";
import { paymentReceivedEmail, sendEmail } from "../_shared/email.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "submit-utr"); if (__off) return __off;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const paymentId = String(body.payment_id || "").trim();
    const receipt = String(body.receipt || "").trim();
    const utrRaw = String(body.utr || "").trim().toUpperCase();
    const email = String(body.email || "").trim().toLowerCase();

    if (!paymentId && !receipt) {
      return json({ error: "payment_id or receipt required" }, 400);
    }
    if (!/^[A-Z0-9]{8,30}$/.test(utrRaw)) {
      return json({ error: "Enter a valid UTR / UPI ref (8–30 letters/numbers)" }, 400);
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    let q = supabase
      .from("payments")
      .select("id, status, provider, buyer_email, buyer_name, amount, level, payu_txnid")
      .limit(1);
    if (paymentId) q = q.eq("id", paymentId);
    else q = q.eq("payu_txnid", receipt);

    const { data: rows, error } = await q;
    if (error) {
      console.error(error);
      return json({ error: "Lookup failed" }, 500);
    }
    const pay = rows?.[0];
    if (!pay) return json({ error: "Payment not found" }, 404);

    if (pay.provider && pay.provider !== "manual_upi") {
      return json({ error: "This payment is not a manual UPI order" }, 400);
    }
    if (pay.status === "paid" || pay.status === "paid_limit_exceeded") {
      return json({
        ok: true,
        status: "already",
        payment_id: pay.id,
        message: "Already approved — check dashboard login.",
      });
    }
    if (pay.status === "awaiting_review") {
      return json({
        ok: true,
        status: "awaiting_review",
        payment_id: pay.id,
        message: "UTR already submitted. Please wait for confirmation (usually 10 seconds to 1 minute).",
      });
    }
    if (pay.status !== "created") {
      return json({ error: `Payment status is ${pay.status}` }, 400);
    }

    if (email && pay.buyer_email && email !== String(pay.buyer_email).toLowerCase()) {
      return json({ error: "Email does not match this order" }, 403);
    }

    // Soft duplicate UTR check
    const { data: dup } = await supabase
      .from("payments")
      .select("id")
      .eq("upi_utr", utrRaw)
      .neq("id", pay.id)
      .in("status", ["awaiting_review", "paid", "paid_limit_exceeded"])
      .limit(1)
      .maybeSingle();
    if (dup) {
      return json({ error: "This UTR is already used on another order" }, 409);
    }

    const { error: upErr } = await supabase.from("payments").update({
      status: "awaiting_review",
      upi_utr: utrRaw,
    }).eq("id", pay.id).eq("status", "created");

    if (upErr) {
      console.error(upErr);
      return json({ error: "Could not save UTR" }, 500);
    }

    // Branded confirmation — non-blocking
    const to = String(pay.buyer_email || email || "").trim().toLowerCase();
    if (to) {
      const tpl = paymentReceivedEmail({
        name: pay.buyer_name || undefined,
        amount: pay.amount,
        level: pay.level,
        utr: utrRaw,
      });
      try {
        const sent = await sendEmail({ to, subject: tpl.subject, html: tpl.html });
        if (!sent.ok) console.error("payment received email failed", sent.error);
      } catch (e) {
        console.error("payment received email failed", e);
      }
    }

    return json({
      ok: true,
      status: "awaiting_review",
      payment_id: pay.id,
      message: "UTR received. Please wait for confirmation — usually 10 seconds to 1 minute. Keep this window open.",
    });
  } catch (e) {
    console.error(e);
    return json({ error: "Server error" }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
