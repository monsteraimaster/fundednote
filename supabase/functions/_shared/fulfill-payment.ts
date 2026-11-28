import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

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

  // Buyer details come from the server-created Razorpay order (notes), not the browser.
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

  return fulfillRow(supabase, siteUrl, row, {
    email, firstname, phone, level, orderId, paymentId,
  });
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

  // Atomic claim: verify-payment and razorpay-webhook can race on the same order.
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
    return { ok: true, status: "already", redirect: `${siteUrl}/dashboard?paid=1` };
  }

  const release = async () => {
    await supabase.from("payments")
      .update({ razorpay_payment_id: null })
      .eq("id", existingPay.id)
      .eq("razorpay_payment_id", claimToken)
      .not("status", "in", "(paid,paid_limit_exceeded)");
  };

  let userId: string;
  const { data: existingProfile } = await supabase
    .from("profiles")
    .select("id, is_banned")
    .eq("email", ctx.email)
    .maybeSingle();

  if (existingProfile) {
    if (existingProfile.is_banned) {
      await release();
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
      await release();
      return { ok: false, status: "error", redirect: `${siteUrl}/?pay=error`, message: "user create failed" };
    }
    userId = newUser.user.id;
    await supabase.from("profiles").upsert({
      id: userId,
      full_name: ctx.firstname,
      phone: ctx.phone || null,
      email: ctx.email,
    }, { onConflict: "id" });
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
    expires_at: new Date(Date.now() + Number(cfg.challenge_days) * 86400000).toISOString(),
  }).select("id").single();

  if (accErr || !account) {
    console.error("Account create failed:", accErr);
    await release();
    return { ok: false, status: "error", redirect: `${siteUrl}/?pay=error`, message: "account create failed" };
  }

  // Mark paid only after the account exists, so a failure above can be retried.
  await supabase.from("payments").update({
    status: "paid",
    user_id: userId,
    razorpay_order_id: ctx.orderId,
    razorpay_payment_id: ctx.paymentId || null,
  }).eq("id", existingPay.id);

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
