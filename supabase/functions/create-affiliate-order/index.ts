import { v2Disabled } from "../_shared/v2-guard.ts";
// Affiliate signup order — tier-based fee (999 / 1549 / 2099)

import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "create-affiliate-order"); if (__off) return __off;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const { name, email, phone, tier_id, payout_upi, social_handle, application_note } = body;

    if (!name || !email || !phone || tier_id == null) {
      return json({ error: "Name, email, phone and tier are required" }, 400);
    }
    const tierId = Number(tier_id);
    if (!Number.isFinite(tierId) || tierId <= 0) return json({ error: "Invalid tier" }, 400);

    const phone10 = String(phone).replace(/\D/g, "").slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone10)) return json({ error: "Enter a valid Indian phone number" }, 400);
    if (!/^\S+@\S+\.\S+$/.test(String(email))) return json({ error: "Enter a valid email" }, 400);

    const upi = String(payout_upi || "").trim();
    if (!upi || !upi.includes("@")) {
      return json({ error: "Enter a valid UPI ID for commission payouts" }, 400);
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    try {
      const { data: flag } = await supabase
        .from("app_features")
        .select("enabled")
        .eq("key", "affiliate_program_enabled")
        .maybeSingle();
      if (flag?.enabled === false) {
        return json({ error: "Affiliate program temporarily closed" }, 503);
      }
    } catch (_) { /* optional */ }

    const { data: tier, error: tierErr } = await supabase
      .from("affiliate_tiers")
      .select("*")
      .eq("id", tierId)
      .eq("is_active", true)
      .maybeSingle();
    if (tierErr || !tier) return json({ error: "Affiliate tier not found" }, 400);

    const emailNorm = String(email).trim().toLowerCase();
    const { data: prof } = await supabase.from("profiles").select("id").eq("email", emailNorm).maybeSingle();
    if (prof?.id) {
      const { data: aff2 } = await supabase.from("affiliates").select("status").eq("user_id", prof.id).maybeSingle();
      if (aff2 && ["active", "pending_review"].includes(aff2.status)) {
        return json({ error: "You already have an affiliate application on file" }, 400);
      }
    }

    const amountNum = Number(tier.signup_fee);
    const receipt = makeReceipt();
    const firstname = String(name).trim().slice(0, 60);

    const manualVpa = String(Deno.env.get("MANUAL_UPI_VPA") || "").trim();
    const forced = String(Deno.env.get("PAYMENT_PROVIDER") || "").trim().toLowerCase();
    const useManual = forced === "manual_upi" || (!!manualVpa && forced !== "razorpay");

    if (useManual) {
      if (!manualVpa.includes("@")) {
        return json({ error: "Manual UPI not configured" }, 503);
      }
      const payeeName = String(Deno.env.get("MANUAL_UPI_NAME") || "Funded Note").trim().slice(0, 50);

      const { data: payRow, error: payErr } = await supabase.from("payments").insert({
        user_id: null,
        level: 0,
        amount: amountNum,
        payu_txnid: receipt,
        status: "created",
        provider: "manual_upi",
        payment_type: "affiliate_signup",
        affiliate_tier_pct: tier.commission_pct,
        buyer_name: firstname,
        buyer_email: emailNorm,
        buyer_phone: phone10,
        affiliate_meta: {
          tier_id: tierId,
          tier_label: tier.label,
          payout_upi: upi,
          social_handle: String(social_handle || "").trim().slice(0, 120),
          application_note: String(application_note || "").trim().slice(0, 500),
        },
      }).select("id").single();

      if (payErr || !payRow) {
        console.error("affiliate payment insert:", payErr);
        const hint = payErr?.code === "23503" ? " (level config)" : "";
        return json({ error: "Could not create payment record" + hint }, 500);
      }

      await supabase.from("payments").update({ razorpay_order_id: receipt }).eq("id", payRow.id);

      const qrUrl = buildUpiQr(manualVpa, payeeName, amountNum, receipt);
      return json({
        ok: true,
        provider: "manual_upi",
        payment_id: payRow.id,
        receipt,
        amount: amountNum,
        tier: { id: tierId, label: tier.label, commission_pct: tier.commission_pct },
        qr_url: qrUrl,
        prefill: { name: firstname, email: emailNorm, contact: phone10 },
      });
    }

    return json({ error: "Affiliate signup requires manual UPI — contact support" }, 503);
  } catch (e) {
    console.error(e);
    return json({ error: "Server error" }, 500);
  }
});

function makeReceipt() {
  const t = Date.now().toString(36).toUpperCase();
  const r = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `AFF${t}${r}`.slice(0, 20);
}

function buildUpiQr(vpa: string, name: string, amount: number, receipt: string) {
  const params = new URLSearchParams({
    pa: vpa,
    pn: name,
    am: amount.toFixed(2),
    cu: "INR",
    tn: `Funded Note Affiliate ${receipt}`,
  });
  return `https://api.qrserver.com/v1/create-qr-code/?size=280x280&data=${encodeURIComponent("upi://pay?" + params.toString())}`;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
