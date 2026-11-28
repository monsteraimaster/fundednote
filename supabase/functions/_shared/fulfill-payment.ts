import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { challengeExpiresAt } from "./challenge-expiry.ts";

export type FulfillInput = {
  orderId: string;
  paymentId: string;
  email: string;
  name: string;
  phone: string;
  level: number;
};

export type FulfillResult =
  | { ok: true; status: "paid" | "already" | "limit" | "processing"; redirect: string }
  | { ok: false; status: "banned" | "missing" | "unknown" | "error"; redirect: string; message: string };

export async function fulfillPaidOrder(input: FulfillInput): Promise<FulfillResult> {
  const siteUrl = (Deno.env.get("SITE_URL") ?? "https://fundednote.in").replace(/\/$/, "");
  const orderId = String(input.orderId || "");
  const paymentId = String(input.paymentId || "");

  if (!orderId) {
    return { ok: false, status: "missing", redirect: `${siteUrl}/?pay=missing`, message: "missing data" };
  }

  // Buyer details come from the server-created Razorpay order (notes) when available, not the browser.
  const order = await fetchRazorpay(`/orders/${encodeURIComponent(orderId)}`).catch((e) => {
    console.warn("Razorpay order fetch failed:", e);
    return null;
  });
  const notes = (order?.notes ?? {}) as Record<string, string>;
  const email = String(notes.email || input.email || "").trim().toLowerCase();
  const phone = String(notes.phone || input.phone || "").replace(/\D/g, "").slice(-10);
  const firstname = String(notes.name || input.name || "Trader").trim().slice(0, 60) || "Trader";

  if (!email) {
    return { ok: false, status: "missing", redirect: `${siteUrl}/?pay=missing`, message: "missing data" };
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const { data: existingPay } = await supabase
    .from("payments")
    .select("id, status, level, razorpay_payment_id")
    .eq("razorpay_order_id", orderId)
    .maybeSingle();

  let row = existingPay;
  if (!row) {
    // Fallback: receipt stored in payu_txnid during create-order
    const { data: byReceipt } = await supabase
      .from("payments")
      .select("id, status, level, razorpay_payment_id")
      .eq("payu_txnid", orderId)
      .maybeSingle();
    row = byReceipt;
  }
  if (!row) {
    return { ok: false, status: "unknown", redirect: `${siteUrl}/?pay=unknown`, message: "unknown order" };
  }

  // Level is always the one priced at create-order time (payments row), never the client value.
  const level = Number(row.level);
  if (!level) {
    return { ok: false, status: "missing", redirect: `${siteUrl}/?pay=missing`, message: "missing level" };
  }

  return fulfillRow(supabase, siteUrl, row, { email, firstname, phone, level, orderId, paymentId });
}

/** Razorpay REST GET with server keys. Returns null if keys are not configured. */
export async function fetchRazorpay(path: string): Promise<Record<string, unknown> | null> {
  const keyId = Deno.env.get("RAZORPAY_KEY_ID");
  const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
  if (!keyId || !keySecret) return null;
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    headers: { Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}` },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Razorpay ${path} → ${res.status}`);
  return data;
}

const CLAIM_PREFIX = "claim:";
const CLAIM_STALE_MS = 10 * 60 * 1000;

async function fulfillRow(
  supabase: SupabaseClient,
  siteUrl: string,
  existingPay: { id: string; status: string; level: number; razorpay_payment_id?: string | null },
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

  // Atomic claim: verify-payment, razorpay-webhook and cron-watchdog can race on the same order.
  // Only the caller that flips razorpay_payment_id from NULL gets to create the account.
  // The token carries its claim time so a claim left by a crashed/timed-out run can be taken over.
  const claimToken = `${CLAIM_PREFIX}${Date.now()}:${ctx.paymentId || ctx.orderId}`;
  const claimQuery = () =>
    supabase
      .from("payments")
      .update({ razorpay_payment_id: claimToken, razorpay_order_id: ctx.orderId })
      .eq("id", existingPay.id)
      .not("status", "in", "(paid,paid_limit_exceeded)");
  let { data: claimed } = await claimQuery().is("razorpay_payment_id", null).select("id");
  if (!claimed?.length) {
    const { data: cur } = await supabase.from("payments")
      .select("status, razorpay_payment_id").eq("id", existingPay.id).maybeSingle();
    const held = String(cur?.razorpay_payment_id ?? "");
    if (!cur || cur.status === "paid" || cur.status === "paid_limit_exceeded" || !held.startsWith(CLAIM_PREFIX)) {
      return { ok: true, status: "already", redirect: `${siteUrl}/dashboard?paid=1` };
    }
    const heldAt = Number(held.slice(CLAIM_PREFIX.length).split(":")[0]) || 0;
    if (Date.now() - heldAt < CLAIM_STALE_MS) {
      return { ok: true, status: "processing", redirect: `${siteUrl}/dashboard?paid=1` };
    }
    ({ data: claimed } = await claimQuery().eq("razorpay_payment_id", held).select("id"));
    if (!claimed?.length) {
      return { ok: true, status: "processing", redirect: `${siteUrl}/dashboard?paid=1` };
    }
  }

  // A previous run may have created the account and died before marking the payment paid.
  const { data: prevAcct } = await supabase.from("accounts")
    .select("id, user_id").eq("payment_id", existingPay.id).limit(1).maybeSingle();
  if (prevAcct) {
    await supabase.from("payments").update({
      status: "paid", user_id: prevAcct.user_id, razorpay_order_id: ctx.orderId,
      razorpay_payment_id: ctx.paymentId || null,
    }).eq("id", existingPay.id);
    await creditAffiliate(supabase, existingPay.id);
    return { ok: true, status: "already", redirect: `${siteUrl}/dashboard?paid=1` };
  }

  const release = async () => {
    await supabase.from("payments")
      .update({ razorpay_payment_id: null })
      .eq("id", existingPay.id)
      .eq("razorpay_payment_id", claimToken)
      .not("status", "in", "(paid,paid_limit_exceeded)");
  };

  // Resolve auth user: profile by email → create → if already exists (Google login), reuse auth user
  const resolved = await resolveOrCreateUser(supabase, ctx);
  if (!resolved.ok) {
    await release();
    return {
      ok: false,
      status: resolved.status,
      redirect: `${siteUrl}/?pay=${resolved.status}`,
      message: resolved.message,
    };
  }
  const userId = resolved.userId;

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
    await creditAffiliate(supabase, existingPay.id);
    return { ok: true, status: "limit", redirect: `${siteUrl}/dashboard?pay=limit` };
  }

  const { data: cfg } = await supabase
    .from("level_config")
    .select("*")
    .eq("level", ctx.level)
    .single();
  if (!cfg) {
    await release();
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
    expires_at: await challengeExpiresAt(supabase, cfg.challenge_days),
  }).select("id").single();

  if (accErr || !account) {
    console.error("Account create failed:", accErr);
    await release();
    return { ok: false, status: "error", redirect: `${siteUrl}/?pay=error`, message: "account create failed" };
  }

  // Mark paid only after the account exists, so a failure above can be retried.
  const { error: paidErr } = await supabase.from("payments").update({
    status: "paid",
    user_id: userId,
    razorpay_order_id: ctx.orderId,
    razorpay_payment_id: ctx.paymentId || null,
  }).eq("id", existingPay.id);
  if (paidErr) {
    // Account exists and is linked by payment_id; a retry reuses it and marks paid.
    console.error("mark paid failed:", paidErr);
    return { ok: false, status: "error", redirect: `${siteUrl}/?pay=error`, message: "mark paid failed" };
  }
  await creditAffiliate(supabase, existingPay.id);

  await supabase.from("audit_log").insert({
    account_id: account.id,
    event: "account_created",
    detail: {
      level: ctx.level,
      size,
      payment_id: ctx.paymentId,
      email: ctx.email,
      provider: ctx.paymentId?.startsWith("manual_") || /^[A-Z0-9]{8,30}$/.test(ctx.paymentId || "")
        ? "manual_upi"
        : "razorpay",
      order_id: ctx.orderId,
      utr: ctx.paymentId,
    },
  });

  await supabase.auth.admin.generateLink({
    type: "magiclink",
    email: ctx.email,
    options: { redirectTo: siteUrl },
  }).catch((e) => console.error("Magic link failed (non-fatal):", e));

  console.log(`Account created: ${account.id} for ${ctx.email} (Level ${ctx.level})`);
  return { ok: true, status: "paid", redirect: `${siteUrl}/dashboard?paid=1` };
}

async function creditAffiliate(supabase: SupabaseClient, paymentId: string) {
  const { error } = await supabase.rpc("credit_affiliate_commission", { p_payment_id: paymentId });
  if (error) console.error("affiliate commission:", error);
}

/** Find or create auth user + profile. Handles Google users who exist in auth but lack profiles.email. */
async function resolveOrCreateUser(
  supabase: SupabaseClient,
  ctx: { email: string; firstname: string; phone: string },
): Promise<
  | { ok: true; userId: string }
  | { ok: false; status: "banned" | "error"; message: string }
> {
  const { data: byEmail } = await supabase
    .from("profiles")
    .select("id, is_banned")
    .eq("email", ctx.email)
    .maybeSingle();

  if (byEmail) {
    if (byEmail.is_banned) {
      return { ok: false, status: "banned", message: "banned" };
    }
    return { ok: true, userId: byEmail.id };
  }

  const { data: created, error: createErr } = await supabase.auth.admin.createUser({
    email: ctx.email,
    email_confirm: true,
    user_metadata: { full_name: ctx.firstname, phone: ctx.phone },
  });

  let userId = created?.user?.id || "";

  if (!userId) {
    // Typical case: buyer already signed in with Google — auth.users exists, profiles.email missing
    const msg = String(createErr?.message || "").toLowerCase();
    const already =
      msg.includes("already") ||
      msg.includes("registered") ||
      msg.includes("exists") ||
      createErr?.status === 422;

    if (!already) {
      console.error("User create failed:", createErr);
      return {
        ok: false,
        status: "error",
        message: `user create failed${createErr?.message ? ": " + createErr.message : ""}`,
      };
    }

    // generateLink returns existing user without creating a duplicate
    const { data: link, error: linkErr } = await supabase.auth.admin.generateLink({
      type: "magiclink",
      email: ctx.email,
    });
    userId = link?.user?.id || "";
    if (!userId) {
      console.error("Could not resolve existing auth user:", createErr, linkErr);
      return {
        ok: false,
        status: "error",
        message: `user create failed${createErr?.message ? ": " + createErr.message : ""}`,
      };
    }
  }

  const { data: byId } = await supabase
    .from("profiles")
    .select("id, is_banned, email")
    .eq("id", userId)
    .maybeSingle();

  if (byId?.is_banned) {
    return { ok: false, status: "banned", message: "banned" };
  }

  if (!byId) {
    const tryInsert = async (phoneVal: string | null) =>
      supabase.from("profiles").insert({
        id: userId,
        full_name: ctx.firstname,
        phone: phoneVal,
        email: ctx.email,
      });

    let { error: insErr } = await tryInsert(ctx.phone || null);
    // phone may already belong to another profile (unique constraint)
    if (insErr && /phone|unique|duplicate/i.test(String(insErr.message || ""))) {
      console.warn("Profile insert phone conflict, retry without phone:", insErr.message);
      ({ error: insErr } = await tryInsert(null));
    }
    if (insErr) {
      console.error("Profile insert failed:", insErr);
      const { data: again } = await supabase.from("profiles").select("id").eq("id", userId).maybeSingle();
      if (!again) {
        return { ok: false, status: "error", message: "profile create failed" };
      }
    }
  } else if (!byId.email || String(byId.email).toLowerCase() !== ctx.email) {
    await supabase.from("profiles").update({
      email: ctx.email,
    }).eq("id", userId);
  }

  return { ok: true, userId };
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
