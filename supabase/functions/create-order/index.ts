// ============================================================
// FUNDED NOTE — Edge Function: create-order
// Razorpay Orders API → card-only Checkout on frontend
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const { name, email, phone, level } = await req.json();

    if (!name || !email || !phone || level == null) {
      return json({ error: "Name, email, phone and level are required" }, 400);
    }
    const levelNum = Number(level);
    if (!Number.isFinite(levelNum) || levelNum <= 0) {
      return json({ error: "Invalid level" }, 400);
    }
    const phone10 = String(phone).replace(/\D/g, "").slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone10)) {
      return json({ error: "Enter a valid Indian phone number" }, 400);
    }
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      return json({ error: "Enter a valid email" }, 400);
    }

    const keyId = Deno.env.get("RAZORPAY_KEY_ID");
    const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
    if (!keyId || !keySecret) {
      return json({ error: "Razorpay keys are not set on the server" }, 503);
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: cfg, error: cfgErr } = await supabase
      .from("level_config")
      .select("*")
      .eq("level", levelNum)
      .single();
    if (cfgErr || !cfg) return json({ error: "Level config not found" }, 500);
    if (cfg.is_active === false) {
      return json({ error: "This challenge is not available" }, 400);
    }

    try {
      const { data: flags } = await supabase
        .from("app_features")
        .select("key, enabled")
        .in("key", ["new_signups_enabled", "landing_buy_enabled"]);
      for (const f of flags || []) {
        if (f.enabled === false) {
          return json({ error: "Checkout temporarily disabled by admin" }, 503);
        }
      }
    } catch (_) { /* optional */ }

    const amountNum = Number(cfg.fee);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      return json({ error: "Invalid fee config" }, 500);
    }
    const amountPaise = Math.round(amountNum * 100);
    const firstname = String(name).trim().slice(0, 60);
    const emailNorm = String(email).trim().toLowerCase().slice(0, 254);
    const receipt = makeReceipt();
    const productinfo = `Funded Note Level ${levelNum} Challenge`.slice(0, 100);

    const { data: payRow, error: payErr } = await supabase.from("payments").insert({
      user_id: null,
      level: levelNum,
      amount: amountNum,
      payu_txnid: receipt,
      status: "created",
    }).select("id").single();
    if (payErr || !payRow) {
      console.error("payments insert failed:", payErr);
      return json({ error: "Could not create payment record" }, 500);
    }

    const auth = btoa(`${keyId}:${keySecret}`);
    const rzpRes = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: "INR",
        receipt,
        notes: {
          level: String(levelNum),
          email: emailNorm,
          phone: phone10,
          name: firstname,
          payment_row_id: String(payRow.id),
          productinfo,
        },
      }),
    });
    const rzp = await rzpRes.json();
    if (!rzpRes.ok || !rzp?.id) {
      console.error("Razorpay order create failed:", rzp);
      return json({ error: rzp?.error?.description || "Razorpay order failed" }, 502);
    }

    await supabase.from("payments").update({
      razorpay_order_id: rzp.id,
    }).eq("id", payRow.id);

    const siteUrl = (Deno.env.get("SITE_URL") ?? "https://fundednote.in").replace(/\/$/, "");

    return json({
      provider: "razorpay",
      key_id: keyId,
      order_id: rzp.id,
      amount: amountPaise,
      currency: "INR",
      name: "Funded Note",
      description: productinfo,
      prefill: {
        name: firstname,
        email: emailNorm,
        contact: phone10,
      },
      notes: {
        level: String(levelNum),
      },
      // Card only — hide UPI / netbanking / wallet / EMI
      method: {
        card: true,
        netbanking: false,
        upi: false,
        wallet: false,
        emi: false,
      },
      theme: { color: "#E8892E" },
      site_url: siteUrl,
      level: levelNum,
    });
  } catch (e) {
    console.error(e);
    return json({ error: "Server error" }, 500);
  }
});

function makeReceipt() {
  const t = Date.now().toString(36);
  const r = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  return `fn${t}${r}`.slice(0, 40);
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
