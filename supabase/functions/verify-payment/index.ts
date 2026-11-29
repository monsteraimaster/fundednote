import { v2Disabled } from "../_shared/v2-guard.ts";
// ============================================================
// FUNDED NOTE — verify-payment
// Razorpay Checkout handler → signature verify → fulfill
// ============================================================

import {
  fulfillPaidOrder,
  hmacSha256Hex,
  timingSafeEqual,
} from "../_shared/fulfill-payment.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "verify-payment"); if (__off) return __off;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const orderId = String(body.razorpay_order_id || "");
    const paymentId = String(body.razorpay_payment_id || "");
    const signature = String(body.razorpay_signature || "");
    const email = String(body.email || "").trim().toLowerCase();
    const name = String(body.name || "Trader");
    const phone = String(body.phone || "");
    const level = Number(body.level) || 0;

    if (!orderId || !paymentId || !signature) {
      return json({ error: "Missing Razorpay payment fields" }, 400);
    }

    const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
    if (!keySecret) return json({ error: "Razorpay secret not configured" }, 503);

    const expected = await hmacSha256Hex(keySecret, `${orderId}|${paymentId}`);
    if (!timingSafeEqual(expected, signature.toLowerCase())) {
      return json({ error: "Invalid payment signature" }, 400);
    }

    const result = await fulfillPaidOrder({
      orderId,
      paymentId,
      email,
      name,
      phone,
      level,
    });

    if (!result.ok) {
      return json(
        { ok: false, error: result.message, status: result.status, redirect: result.redirect },
        result.status === "error" ? 500 : 400,
      );
    }

    return json({
      ok: true,
      status: result.status,
      redirect: result.redirect,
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
