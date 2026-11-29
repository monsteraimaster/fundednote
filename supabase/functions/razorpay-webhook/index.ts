import { v2Disabled } from "../_shared/v2-guard.ts";
// ============================================================
// FUNDED NOTE — razorpay-webhook
// Deploy: --no-verify-jwt
// Razorpay Dashboard → Webhooks → payment.captured
// ============================================================

import {
  fetchRazorpay,
  fulfillPaidOrder,
  hmacSha256Hex,
  timingSafeEqual,
} from "../_shared/fulfill-payment.ts";

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "razorpay-webhook"); if (__off) return __off;
  try {
    if (req.method !== "POST") {
      return new Response("method not allowed", { status: 405 });
    }

    const raw = await req.text();
    const webhookSecret = Deno.env.get("RAZORPAY_WEBHOOK_SECRET");
    if (webhookSecret) {
      const sig = req.headers.get("x-razorpay-signature") || "";
      const expected = await hmacSha256Hex(webhookSecret, raw);
      if (!timingSafeEqual(expected, sig.toLowerCase())) {
        console.error("Invalid Razorpay webhook signature");
        return new Response("invalid signature", { status: 400 });
      }
    } else {
      console.warn("RAZORPAY_WEBHOOK_SECRET not set — signature check skipped");
    }

    const event = JSON.parse(raw);
    const eventName = String(event?.event || "");
    if (eventName !== "payment.captured" && eventName !== "order.paid") {
      return new Response("ignored", { status: 200 });
    }

    const payment = event?.payload?.payment?.entity || event?.payload?.order?.entity;
    const orderId = String(
      payment?.order_id ||
        event?.payload?.order?.entity?.id ||
        "",
    );
    const paymentId = String(
      event?.payload?.payment?.entity?.id || payment?.id || "",
    );
    const notes = payment?.notes || event?.payload?.payment?.entity?.notes || {};
    const email = String(notes.email || "").trim().toLowerCase();
    const name = String(notes.name || "Trader");
    const phone = String(notes.phone || "");
    const level = Number(notes.level);

    if (!orderId) {
      return new Response("missing order", { status: 200 });
    }

    if (!webhookSecret) {
      // Unsigned webhook: confirm with Razorpay that this payment is really captured for this order.
      const verified = paymentId
        ? await fetchRazorpay(`/payments/${encodeURIComponent(paymentId)}`).catch(() => null)
        : null;
      if (!verified || verified.status !== "captured" || String(verified.order_id || "") !== orderId) {
        console.error("Unsigned webhook could not be verified with Razorpay API", orderId, paymentId);
        return new Response("unverified", { status: 400 });
      }
    }

    const result = await fulfillPaidOrder({
      orderId,
      paymentId,
      email,
      name,
      phone,
      level,
    });

    console.log("razorpay-webhook fulfill", result.status, orderId);
    // Non-2xx makes Razorpay retry transient failures (user/account create errors).
    // "processing": another run holds the claim — make Razorpay retry so a crashed run gets picked up.
    if ((!result.ok && result.status === "error") || result.status === "processing") {
      return new Response("fulfill failed", { status: 500 });
    }
    return new Response("ok", { status: 200 });
  } catch (e) {
    console.error("razorpay-webhook error:", e);
    return new Response("error", { status: 500 });
  }
});
