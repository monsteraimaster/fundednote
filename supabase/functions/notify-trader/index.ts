import { v2Disabled } from "../_shared/v2-guard.ts";
// ============================================================

// FUNDED NOTE — notify-trader

// Admin-triggered branded emails (challenge approved, etc.)

// Deploy: verify JWT = ON

// ============================================================



import { createClient } from "npm:@supabase/supabase-js@2";

import { challengeApprovedEmail, sendEmail } from "../_shared/email.ts";
// _shared/email.ts has no affiliate template; reuse the approval email so the module boots (function is retired in V2).
const affiliateSignupApprovedEmail = (o: any) => challengeApprovedEmail(o);



const corsHeaders = {

  "Access-Control-Allow-Origin": "*",

  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",

  "Access-Control-Allow-Methods": "POST, OPTIONS",

};



const ADMIN_EMAILS = ["jaidcrack3@gmail.com", "jaidulrk4rapper@gmail.com"];



Deno.serve(async (req) => {
  const __off = v2Disabled(req, "notify-trader"); if (__off) return __off;

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });



  try {

    const body = await req.json();

    const type = String(body.type || "").trim();

    const payment_id = String(body.payment_id || "").trim();



    const jwt = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");

    const admin = createClient(

      Deno.env.get("SUPABASE_URL")!,

      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,

    );

    const { data: { user } } = await admin.auth.getUser(jwt);

    if (!user) return json({ error: "Login required" }, 401);



    const email = String(user.email || "").toLowerCase();

    const { data: profile } = await admin.from("profiles")

      .select("is_admin").eq("id", user.id).maybeSingle();

    const isAdmin = !!profile?.is_admin || ADMIN_EMAILS.includes(email);

    if (!isAdmin) return json({ error: "Admin access required" }, 403);



    if (!payment_id) return json({ error: "payment_id required" }, 400);



    const { data: pay, error } = await admin.from("payments")

      .select("id, status, buyer_email, buyer_name, level, amount, payment_type, affiliate_tier_pct")

      .eq("id", payment_id).maybeSingle();

    if (error) return json({ error: error.message }, 500);

    if (!pay) return json({ error: "Payment not found" }, 404);

    if (pay.status !== "paid" && pay.status !== "paid_limit_exceeded") {

      return json({ error: "Payment not approved yet (status: " + pay.status + ")" }, 400);

    }

    if (!pay.buyer_email) return json({ error: "No buyer email" }, 400);



    const isAffiliate = pay.payment_type === "affiliate_signup" || Number(pay.level) === 0;



    if (type === "challenge_approved" || type === "affiliate_signup_approved") {

      const tpl = isAffiliate || type === "affiliate_signup_approved"

        ? affiliateSignupApprovedEmail({

          name: pay.buyer_name || "Partner",

          amount: pay.amount,

          commission_pct: pay.affiliate_tier_pct,

        })

        : challengeApprovedEmail({

          name: pay.buyer_name || "Trader",

          level: pay.level,

          amount: pay.amount,

        });

      const sent = await sendEmail({

        to: pay.buyer_email,

        subject: tpl.subject,

        html: tpl.html,

      });

      if (!sent.ok) return json({ error: "Email failed: " + (sent.error || "unknown") }, 502);

      return json({ ok: true, message: "Approval email sent", email_id: sent.id });

    }



    return json({ error: "Unknown type" }, 400);

  } catch (e) {

    console.error(e);

    return json({ error: "Server error: " + (e as Error).message }, 500);

  }

});



function json(body: unknown, status = 200) {

  return new Response(JSON.stringify(body), {

    status,

    headers: { ...corsHeaders, "Content-Type": "application/json" },

  });

}

