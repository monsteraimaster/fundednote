import { createClient } from "npm:@supabase/supabase-js@2";

export type FulfillInput = {
  orderId: string;
  paymentId: string;
  email: string;
  name: string;
  phone: string;
  level: number;
};

export type FulfillResult =
  | { ok: true; status: "paid" | "already" | "limit"; redirect: string }
  | { ok: false; status: "banned" | "missing" | "unknown" | "error"; redirect: string; message: string };

export async function fulfillPaidOrder(input: FulfillInput): Promise<FulfillResult> {
  const siteUrl = (Deno.env.get("SITE_URL") ?? "https://fundednote.in").replace(/\/$/, "");
  const email = String(input.email || "").trim().toLowerCase();
  const level = Number(input.level);
  const phone = String(input.phone || "").replace(/\D/g, "").slice(-10);
  const firstname = String(input.name || "Trader").trim().slice(0, 60) || "Trader";
  const orderId = String(input.orderId || "");
  const paymentId = String(input.paymentId || "");

  if (!email || !level || !orderId) {
    return { ok: false, status: "missing", redirect: `${siteUrl}/?pay=missing`, message: "missing data" };
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const { data: existingPay } = await supabase
    .from("payments")
    .select("id, status, level")
    .eq("razorpay_order_id", orderId)
    .maybeSingle();

  if (!existingPay) {
    // Fallback: receipt stored in payu_txnid during create-order
    const { data: byReceipt } = await supabase
      .from("payments")
      .select("id, status, level")
      .eq("payu_txnid", orderId)
      .maybeSingle();
    if (!byReceipt) {
      return { ok: false, status: "unknown", redirect: `${siteUrl}/?pay=unknown`, message: "unknown order" };
    }
    return fulfillRow(supabase, siteUrl, byReceipt, {
      email, firstname, phone, level: level || byReceipt.level, orderId, paymentId,
    });
  }

  return fulfillRow(supabase, siteUrl, existingPay, {
    email, firstname, phone, level: level || existingPay.level, orderId, paymentId,
  });
}

async function fulfillRow(
  supabase: ReturnType<typeof createClient>,
  siteUrl: string,
  existingPay: { id: string; status: string; level: number },
  ctx: {
    email: string;
    firstname: string;
    phone: string;
    level: number;
    orderId: string;
    paymentId: string;
  },
): Promise<FulfillResult> {
  if (existingPay.status === "paid" || existingPay.status === "paid_limit_exceeded") {
    return { ok: true, status: "already", redirect: `${siteUrl}/dashboard?paid=1` };
  }

  let userId: string;
  const { data: existingProfile } = await supabase
    .from("profiles")
    .select("id, is_banned")
    .eq("email", ctx.email)
    .maybeSingle();

  if (existingProfile) {
    if (existingProfile.is_banned) {
      return { ok: false, status: "banned", redirect: `${siteUrl}/?pay=banned`, message: "banned" };
    }
    userId = existingProfile.id;
  } else {
    const { data: newUser, error: userErr } = await supabase.auth.admin.createUser({
      email: ctx.email,
      email_confirm: true,
      user_metadata: { full_name: ctx.firstname, phone: ctx.phone },
    });
    if (userErr || !newUser?.user) {
      console.error("User create failed:", userErr);
      return { ok: false, status: "error", redirect: `${siteUrl}/?pay=error`, message: "user create failed" };
    }
    userId = newUser.user.id;
    await supabase.from("profiles").insert({
      id: userId,
      full_name: ctx.firstname,
      phone: ctx.phone || null,
      email: ctx.email,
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
      razorpay_order_id: ctx.orderId,
      razorpay_payment_id: ctx.paymentId || null,
    }).eq("id", existingPay.id);
    return { ok: true, status: "limit", redirect: `${siteUrl}/dashboard?pay=limit` };
  }

  await supabase.from("payments").update({
    status: "paid",
    user_id: userId,
    razorpay_order_id: ctx.orderId,
    razorpay_payment_id: ctx.paymentId || null,
  }).eq("id", existingPay.id);

  const { data: cfg } = await supabase
    .from("level_config")
    .select("*")
    .eq("level", ctx.level)
    .single();
  if (!cfg) {
    return { ok: false, status: "error", redirect: `${siteUrl}/?pay=error`, message: "config missing" };
  }
  const size = Number(cfg.account_size);

  const { data: account, error: accErr } = await supabase.from("accounts").insert({
    user_id: userId,
    payment_id: existingPay.id,
    level: ctx.level,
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
    return { ok: false, status: "error", redirect: `${siteUrl}/?pay=error`, message: "account create failed" };
  }

  await supabase.from("audit_log").insert({
    account_id: account.id,
    event: "account_created",
    detail: {
      level: ctx.level,
      size,
      payment_id: ctx.paymentId,
      email: ctx.email,
      provider: "razorpay",
      order_id: ctx.orderId,
    },
  });

  await supabase.auth.admin.generateLink({
    type: "magiclink",
    email: ctx.email,
    options: { redirectTo: siteUrl },
  }).catch((e) => console.error("Magic link failed (non-fatal):", e));

  console.log(`Account created: ${account.id} for ${ctx.email} (Level ${ctx.level}) via Razorpay`);
  return { ok: true, status: "paid", redirect: `${siteUrl}/dashboard?paid=1` };
}

export async function hmacSha256Hex(secret: string, message: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}
