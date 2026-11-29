import { v2Disabled } from "../_shared/v2-guard.ts";
// ============================================================
// FUNDED NOTE — Edge Function 8: request-payout
// Funded trader payout → validations → payout row
// Rules: funded only, profit >= 2.5% of initial, Mon+Tue (IST) only,
//        one-time PAN + UPI lock; mismatch → freeze accounts
// Deploy: verify JWT = ON
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const UPI_RE = /^[\w.\-]{2,}@[a-zA-Z]{2,}$/;
const MIN_PROFIT_PCT = 2.5;
/** IST weekday indices allowed for payout requests: Mon=1, Tue=2 */
const PAYOUT_DAYS_IST = new Set([1, 2]);

/** IST weekday: 0=Sun … 1=Mon … 6=Sat */
function istWeekday(d = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
  }).formatToParts(d);
  const wd = parts.find((p) => p.type === "weekday")?.value || "";
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd);
}

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "request-payout"); if (__off) return __off;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const account_id = body.account_id;
    const upi_id = String(body.upi_id || "").trim().toLowerCase();
    const panRaw = String(body.pan || "").trim().toUpperCase();
    const phone = String(body.phone || "").replace(/\D/g, "").slice(-10);

    const jwt = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user) return json({ error: "Login required" }, 401);

    try {
      const { data: wflag } = await admin.from("app_features")
        .select("enabled").eq("key", "withdrawals_enabled").maybeSingle();
      if (wflag && wflag.enabled === false) {
        return json({ error: "Withdrawals temporarily disabled by admin" }, 503);
      }
    } catch (_) { /* optional CMS table */ }

    if (!account_id) return json({ error: "account_id required" }, 400);
    if (!PAN_RE.test(panRaw)) return json({ error: "Valid PAN daalo (e.g. ABCDE1234F)" }, 400);
    if (!UPI_RE.test(upi_id) && !/^\d{10}@[a-zA-Z]{2,}$/.test(upi_id)) {
      return json({ error: "Valid UPI ID daalo" }, 400);
    }
    if (phone && !/^[6-9]\d{9}$/.test(phone)) {
      return json({ error: "Valid 10-digit phone daalo" }, 400);
    }

    const { data: acct } = await admin.from("accounts")
      .select("*").eq("id", account_id).eq("user_id", user.id).single();
    if (!acct) return json({ error: "Account nahi mila" }, 404);
    if (acct.phase !== "funded") return json({ error: "Payout sirf funded accounts pe milta hai" }, 400);
    if (acct.status === "frozen") {
      return json({ error: "Account frozen hai — support@fundednote.in pe likho" }, 403);
    }
    if (acct.status !== "funded" && !(acct.phase === "funded" && acct.status === "active")) {
      return json({ error: `Account status: ${acct.status} — payout allowed nahi` }, 400);
    }

    const { data: profile } = await admin.from("profiles")
      .select("pan, upi_id, phone, payout_locked, full_name")
      .eq("id", user.id).maybeSingle();

    const lockedPan = String(profile?.pan || "").trim().toUpperCase();
    const lockedUpi = String(profile?.upi_id || "").trim().toLowerCase();
    const isLocked = profile?.payout_locked === true && !!lockedPan && !!lockedUpi;

    if (isLocked) {
      if (panRaw !== lockedPan || upi_id !== lockedUpi) {
        await freezeUserForPayoutFraud(admin, user.id, account_id, {
          reason: "Payout identity mismatch — PAN/UPI locked values se alag",
          submitted_pan: panRaw,
          locked_pan: lockedPan,
          submitted_upi: upi_id,
          locked_upi: lockedUpi,
        });
        return json({
          error: "PAN / UPI pehli withdrawal se match nahi karta. Accounts freeze. Support: support@fundednote.in",
          frozen: true,
        }, 403);
      }
    } else if (lockedPan && panRaw !== lockedPan) {
      await freezeUserForPayoutFraud(admin, user.id, account_id, {
        reason: "PAN change attempt after first save",
        submitted_pan: panRaw,
        locked_pan: lockedPan,
      });
      return json({
        error: "PAN pehle se locked hai aur match nahi karta. Accounts freeze. Support: support@fundednote.in",
        frozen: true,
      }, 403);
    }

    const { data: openPos } = await admin.from("positions")
      .select("id").eq("account_id", account_id).eq("is_open", true);
    if (openPos?.length) {
      return json({ error: "Pehle sab open positions band karo, phir payout request karo" }, 400);
    }

    const initial = Number(acct.initial_balance);
    const profit = Number(acct.balance) - initial;
    const minProfit = Math.ceil(initial * (MIN_PROFIT_PCT / 100));
    if (profit < minProfit) {
      return json({
        error: `Minimum ${MIN_PROFIT_PCT}% profit chahiye (₹${minProfit}). Abhi: ₹${Math.floor(profit)}`,
      }, 400);
    }

    // Payout requests: Monday + Tuesday only (IST)
    if (!PAYOUT_DAYS_IST.has(istWeekday())) {
      return json({
        error: "Withdraw locked — payout request sirf Monday aur Tuesday (IST) ko open hai. Baaki din option band rehta hai.",
      }, 400);
    }

    const { data: lastPayout } = await admin.from("payouts")
      .select("requested_at, status").eq("account_id", account_id)
      .in("status", ["requested", "paid"])
      .order("requested_at", { ascending: false }).limit(1).maybeSingle();
    if (lastPayout?.status === "requested") {
      return json({ error: "Ek payout request already pending hai" }, 400);
    }

    // Lock identity on first successful path (before insert — same PAN/UPI forever)
    const profilePatch: Record<string, unknown> = {
      pan: isLocked ? lockedPan : panRaw,
      upi_id: isLocked ? lockedUpi : upi_id,
      payout_locked: true,
    };
    if (phone) profilePatch.phone = phone;
    await admin.from("profiles").update(profilePatch).eq("id", user.id);

    const { data: cfg } = await admin.from("level_config").select("*").eq("level", acct.level).single();
    const splitPct = Number(cfg?.profit_split_pct ?? 95);
    const payoutAmount = Math.floor(profit * splitPct / 100);

    const { data: trades } = await admin.from("positions")
      .select("instrument_id, lots, avg_entry, exit_price, realized_pnl, exit_reason, opened_at, closed_at")
      .eq("account_id", account_id).eq("is_open", false).order("closed_at", { ascending: false }).limit(100);
    const { data: dstats } = await admin.from("daily_stats")
      .select("*").eq("account_id", account_id).order("trade_date");

    const { data: payout, error: pErr } = await admin.from("payouts").insert({
      account_id,
      user_id: user.id,
      gross_profit: profit,
      split_pct: splitPct,
      payout_amount: payoutAmount,
      status: "requested",
      compliance_report: {
        balance: acct.balance,
        initial: acct.initial_balance,
        pan: panRaw,
        upi_id,
        phone: phone || profile?.phone || null,
        payout_locked: true,
        trades_count: trades?.length ?? 0,
        trades: trades ?? [],
        daily_stats: dstats ?? [],
        generated_at: new Date().toISOString(),
      },
    }).select("id").single();
    if (pErr) return json({ error: "Payout request fail: " + pErr.message }, 500);

    await admin.from("audit_log").insert({
      account_id,
      event: "payout_requested",
      detail: {
        payout_id: payout.id,
        gross: profit,
        amount: payoutAmount,
        split: splitPct,
        pan: panRaw,
        upi_id,
      },
    });

    return json({
      ok: true,
      payout_id: payout.id,
      gross_profit: profit,
      split_pct: splitPct,
      payout_amount: payoutAmount,
      pan_locked: true,
    });
  } catch (e) {
    console.error(e);
    return json({ error: "Server error: " + (e as Error).message }, 500);
  }
});

async function freezeUserForPayoutFraud(
  admin: ReturnType<typeof createClient>,
  userId: string,
  accountId: string,
  detail: Record<string, unknown>,
) {
  const reason = String(detail.reason || "Payout identity mismatch").slice(0, 240);
  await admin.from("accounts").update({
    status: "frozen",
    result_reason: reason,
  }).eq("user_id", userId).in("status", ["active", "funded", "passed"]);

  await admin.from("audit_log").insert({
    account_id: accountId,
    event: "payout_identity_freeze",
    detail: { ...detail, user_id: userId },
  });

  // Open flag for ops desk
  const { error: flagErr } = await admin.from("flags").insert({
    user_id: userId,
    account_id: accountId,
    type: "payout_identity_mismatch",
    status: "open",
    evidence: detail,
  });
  if (flagErr) console.error("flag insert:", flagErr);
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
