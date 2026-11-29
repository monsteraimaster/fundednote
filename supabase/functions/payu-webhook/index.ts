import { v2Disabled } from "../_shared/v2-guard.ts";
// ============================================================
// FUNDED NOTE — Edge Function: payu-webhook
// Deploy name: payu-webhook (verify_jwt = OFF)
// PayU surl/furl + S2S webhook → verify reverse hash → account create
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "payu-webhook"); if (__off) return __off;
  const url = new URL(req.url);
  const wantsRedirect = url.searchParams.get("redirect") === "1";
  const siteUrl = (Deno.env.get("SITE_URL") ?? "https://fundednote.in").replace(/\/$/, "");

  try {
    if (req.method === "GET" && wantsRedirect) {
      // Accidental browser GET — send home
      return redirect(`${siteUrl}/dashboard`);
    }

    const params = await readParams(req);
    const key = Deno.env.get("PAYU_KEY")!;
    const salt = Deno.env.get("PAYU_SALT")!;

    const status = String(params.status ?? "").toLowerCase();
    const txnid = String(params.txnid ?? "");
    const amount = String(params.amount ?? "");
    const productinfo = String(params.productinfo ?? "");
    const firstname = String(params.firstname ?? "");
    const email = String(params.email ?? "").trim().toLowerCase();
    const hash = String(params.hash ?? "");
    const mihpayid = String(params.mihpayid ?? "");
    const udf1 = String(params.udf1 ?? "");
    const udf2 = String(params.udf2 ?? "");
    const udf3 = String(params.udf3 ?? "");
    const udf4 = String(params.udf4 ?? "");
    const udf5 = String(params.udf5 ?? "");
    const phone = String(params.phone ?? udf2).replace(/\D/g, "").slice(-10);
    const level = Number(udf1 || params.level);

    if (!txnid || !hash) {
      console.error("PayU missing txnid/hash");
      return wantsRedirect ? redirect(`${siteUrl}/?pay=missing`) : text("missing", 200);
    }

    const expected = await sha512(
      `${salt}|${status}||||||${udf5}|${udf4}|${udf3}|${udf2}|${udf1}|${email}|${firstname}|${productinfo}|${amount}|${txnid}|${key}`,
    );
    if (!timingSafeEqual(expected, hash.toLowerCase())) {
      console.error("Invalid PayU reverse hash", { txnid, status });
      return wantsRedirect ? redirect(`${siteUrl}/?pay=badhash`) : text("invalid hash", 400);
    }

    // Failed / pending — don't create account
    if (status !== "success") {
      console.log("PayU non-success", { txnid, status });
      return wantsRedirect ? redirect(`${siteUrl}/?pay=failed`) : text("ignored", 200);
    }

    if (!email || !level) {
      console.error("Missing email/level", { txnid, email, level });
      return wantsRedirect ? redirect(`${siteUrl}/?pay=missing`) : text("missing data", 200);
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: existingPay } = await supabase
      .from("payments")
      .select("id, status")
      .eq("payu_txnid", txnid)
      .maybeSingle();

    if (existingPay?.status === "paid" || existingPay?.status === "paid_limit_exceeded") {
      return wantsRedirect ? redirect(`${siteUrl}/dashboard?paid=1`) : text("already processed", 200);
    }

    if (!existingPay) {
      console.error("Unknown payu_txnid (no pending payment)", txnid);
      return wantsRedirect ? redirect(`${siteUrl}/?pay=unknown`) : text("unknown txn", 200);
    }

    let userId: string;
    const { data: existingProfile } = await supabase
      .from("profiles")
      .select("id, is_banned")
      .eq("email", email)
      .maybeSingle();

    if (existingProfile) {
      if (existingProfile.is_banned) {
        console.error("Banned user payment attempt:", email);
        return wantsRedirect ? redirect(`${siteUrl}/?pay=banned`) : text("banned", 200);
      }
      userId = existingProfile.id;
    } else {
      const { data: newUser, error: userErr } = await supabase.auth.admin.createUser({
        email,
        email_confirm: true,
        user_metadata: { full_name: firstname || "Trader", phone },
      });
      if (userErr || !newUser?.user) {
        console.error("User create failed:", userErr);
        return wantsRedirect ? redirect(`${siteUrl}/?pay=error`) : text("user create failed", 500);
      }
      userId = newUser.user.id;
      await supabase.from("profiles").insert({
        id: userId,
        full_name: firstname || "Trader",
        phone: phone || null,
        email,
      });
    }

    const { count } = await supabase
      .from("accounts")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("status", "active");

    if ((count ?? 0) >= 3) {
      await supabase.from("payments").update({
        status: "paid_limit_exceeded",
        user_id: userId,
        payu_mihpayid: mihpayid || null,
      }).eq("payu_txnid", txnid);
      console.error("Account limit exceeded for", email);
      return wantsRedirect ? redirect(`${siteUrl}/dashboard?pay=limit`) : text("limit exceeded", 200);
    }

    await supabase.from("payments").update({
      status: "paid",
      user_id: userId,
      payu_mihpayid: mihpayid || null,
    }).eq("payu_txnid", txnid);

    const { data: cfg } = await supabase
      .from("level_config")
      .select("*")
      .eq("level", level)
      .single();
    if (!cfg) {
      console.error("level_config missing", level);
      return wantsRedirect ? redirect(`${siteUrl}/?pay=error`) : text("config missing", 500);
    }
    const size = Number(cfg.account_size);

    const { data: payRow } = await supabase
      .from("payments")
      .select("id")
      .eq("payu_txnid", txnid)
      .maybeSingle();

    const { data: account, error: accErr } = await supabase.from("accounts").insert({
      user_id: userId,
      payment_id: payRow?.id,
      level,
      phase: "challenge",
      status: "active",
      initial_balance: size,
      balance: size,
      equity: size,
      day_start_equity: size,
      expires_at: new Date(Date.now() + Number(cfg.challenge_days) * 86400000).toISOString(),
    }).select("id").single();

    if (accErr) {
      console.error("Account create failed:", accErr);
      return wantsRedirect ? redirect(`${siteUrl}/?pay=error`) : text("account create failed", 500);
    }

    await supabase.from("audit_log").insert({
      account_id: account.id,
      event: "account_created",
      detail: { level, size, payment_id: mihpayid, email, provider: "payu", txnid },
    });

    await supabase.auth.admin.generateLink({
      type: "magiclink",
      email,
      options: { redirectTo: siteUrl },
    }).catch((e) => console.error("Magic link failed (non-fatal):", e));

    console.log(`Account created: ${account.id} for ${email} (Level ${level}) via PayU`);
    return wantsRedirect ? redirect(`${siteUrl}/dashboard?paid=1`) : text("ok", 200);
  } catch (e) {
    console.error("PayU webhook error:", e);
    return wantsRedirect ? redirect(`${siteUrl}/?pay=error`) : text("error", 500);
  }
});

async function readParams(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    const body = await req.json();
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(body ?? {})) {
      if (v != null) out[k] = String(v);
    }
    return out;
  }
  // PayU default: application/x-www-form-urlencoded
  const raw = await req.text();
  const sp = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  for (const [k, v] of sp.entries()) out[k] = v;
  return out;
}

async function sha512(input: string) {
  const buf = await crypto.subtle.digest("SHA-512", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toLowerCase();
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

function text(body: string, status: number) {
  return new Response(body, { status, headers: { "Content-Type": "text/plain" } });
}

function redirect(to: string) {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${esc(to)}"><title>Redirecting…</title></head><body><p>Payment processed. <a href="${esc(to)}">Continue</a></p><script>location.replace(${JSON.stringify(to)})</script></body></html>`,
    {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    },
  );
}

function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
