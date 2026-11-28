// ============================================================
// FUNDED NOTE — Edge Function 4: place-order
// Kaam: Order validate karo (SAB RULES server-side) → fill @ LTP → position banao
// Client kuch bhi bheje, rules yahan enforce hote hai. Cheating impossible.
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
    const { account_id, instrument_id, lots, sl_price, target_price } = await req.json();

    // ---- 1. User auth (JWT se) ----
    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace("Bearer ", "");
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );
    const { data: { user }, error: uErr } = await admin.auth.getUser(jwt);
    if (uErr || !user) return json({ error: "Login required" }, 401);

    // ---- 2. Account check (ownership + tradeable: challenge active OR funded live) ----
    const { data: acct } = await admin.from("accounts")
      .select("*").eq("id", account_id).eq("user_id", user.id).single();
    if (!acct) return json({ error: "Account nahi mila" }, 404);
    const st = String(acct.status || "").toLowerCase();
    const phase = String(acct.phase || "").toLowerCase();
    const dead = ["failed", "disqualified", "banned", "expired", "frozen"].includes(st);
    const tradeOk = !dead && (st === "active" || st === "funded" || (phase === "funded" && !dead));
    if (!tradeOk) {
      return json({ error: `Account ${acct.status} hai — trading allowed nahi` }, 400);
    }

    // Challenge window over (cron-daily may not have run yet) → no new trades
    if (phase === "challenge" && acct.expires_at && new Date(acct.expires_at).getTime() < Date.now()) {
      return json({ error: "Challenge period khatam ho gaya — naye trades allowed nahi" }, 400);
    }

    // Funded: payout pending ho toh trading band (warna approve pe balance reset losses mita deta)
    if (phase === "funded") {
      const { data: pendingPayout } = await admin.from("payouts")
        .select("id").eq("account_id", account_id).eq("status", "requested").limit(1);
      if (pendingPayout?.length) {
        return json({ error: "Payout request pending hai — process hone tak naye trades allowed nahi" }, 400);
      }
    }

    const { data: cfg } = await admin.from("level_config").select("*").eq("level", acct.level).single();
    if (!cfg) return json({ error: "Level config missing" }, 500);
    const LOT_SIZE = cfg.lot_size;

    // ---- 3. Market hours check (IST) ----
    const now = new Date();
    const ist = new Date(now.getTime() + 5.5 * 3600000);
    const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    const day = ist.getUTCDay();
    if (day === 0 || day === 6) return json({ error: "Market band hai (weekend)" }, 400);
    if (mins < 555 || mins > 920) return json({ error: "Market hours: 9:15 AM – 3:20 PM IST (naye orders 3:20 tak)" }, 400);

    // ---- 4. Instrument + live price ----
    const { data: inst } = await admin.from("instruments").select("*").eq("id", instrument_id).single();
    if (!inst) return json({ error: "Invalid instrument. Chain refresh karo." }, 400);

    const { data: px } = await admin.from("live_prices").select("*").eq("instrument_id", instrument_id).single();
    if (!px) return json({ error: "Price nahi mila. Chain refresh karo." }, 400);
    const priceAge = Date.now() - new Date(px.updated_at).getTime();
    if (priceAge > 60000) return json({ error: "Price stale hai (1 min+ purana). Chain refresh karo." }, 400);
    const ltp = Number(px.ltp);
    if (ltp <= 0) return json({ error: "Is strike pe price zero hai, trade nahi ho sakta" }, 400);

    // ============ RULE ENGINE (entry rules) ============
    const nLots = Math.floor(Number(lots));
    const sl = Number(sl_price);
    const tgtRaw = target_price != null && target_price !== "" ? Number(target_price) : null;
    if (tgtRaw !== null && !(Number.isFinite(tgtRaw) && tgtRaw >= 0)) {
      return json({ error: "Target price invalid hai" }, 400);
    }
    const tgt = tgtRaw ? tgtRaw : null;

    // R1: Lots valid + max lots
    if (!nLots || nLots < 1) return json({ error: "Lots kam se kam 1 hona chahiye" }, 400);

    // R2: Expiry day rules (Tuesday / 0DTE)
    const istDateStr = ist.toISOString().slice(0, 10);
    const isExpiryDay = inst.expiry === istDateStr;
    const maxLots = isExpiryDay ? Math.max(1, Math.floor(cfg.max_lots / 2)) : cfg.max_lots;
    if (nLots > maxLots) {
      return json({ error: isExpiryDay
        ? `Expiry day pe max ${maxLots} lot allowed (normal ka 50%)`
        : `Level ${acct.level} pe max ${cfg.max_lots} lots per trade` }, 400);
    }
    if (isExpiryDay && mins > 870) {  // 2:30 PM IST = 870 mins
      return json({ error: "Expiry day pe 2:30 PM ke baad nayi position allowed nahi" }, 400);
    }

    // R3: SL / TP optional — user decide. Agar set hai toh valid hona chahiye.
    const hasSl = Number.isFinite(sl) && sl > 0;
    if (hasSl && sl >= ltp) return json({ error: `SL (${sl}) LTP (${ltp}) se neeche hona chahiye` }, 400);
    if (tgt !== null && tgt <= ltp) return json({ error: `Target (${tgt}) LTP (${ltp}) se upar hona chahiye` }, 400);
    const slPrice = hasSl ? sl : null;

    // R4: (removed) — per-trade 2% risk cap nahi. Bada size allowed.
    // Daily loss / max drawdown breach pe account FAIL (close-position + cron-monitor).

    // R5: Max open premium (50% of balance)
    const cost = ltp * nLots * LOT_SIZE;
    const { data: openPos } = await admin.from("positions")
      .select("lots, avg_entry").eq("account_id", account_id).eq("is_open", true);
    const openPremium = (openPos ?? []).reduce((s, p) => s + p.avg_entry * p.lots * LOT_SIZE, 0);
    const maxPremium = acct.balance * (cfg.max_open_premium_pct / 100);
    if (openPremium + cost > maxPremium) {
      return json({ error: `Open premium limit cross: ₹${(openPremium + cost).toFixed(0)} > ₹${maxPremium.toFixed(0)} (50% of balance)` }, 400);
    }

    // R6: Balance sufficient
    if (cost > acct.balance) return json({ error: "Balance kam hai is trade ke liye" }, 400);
    // ============ RULES PASS ✅ ============

    const riskAmt = hasSl ? (ltp - sl) * nLots * LOT_SIZE : 0;

    // ---- 5. Fill with slippage simulation (+0.05%) ----
    const fillPrice = Math.round(ltp * 1.0005 * 20) / 20; // 0.05 tick round

    const { data: order, error: orderErr } = await admin.from("orders").insert({
      account_id, instrument_id, side: "buy", order_type: "market",
      lots: nLots, sl_price: slPrice, target_price: tgt,
      status: "filled", fill_price: fillPrice, market_ltp_at_fill: ltp,
      filled_at: new Date().toISOString(),
    }).select("id").single();

    if (orderErr || !order) return json({ error: "Order save fail: " + (orderErr?.message || "unknown") }, 500);

    const { data: pos, error: posErr } = await admin.from("positions").insert({
      account_id, instrument_id, lots: nLots,
      avg_entry: fillPrice, sl_price: slPrice, target_price: tgt, is_open: true,
    }).select("id").single();
    if (posErr || !pos) {
      await admin.from("orders").delete().eq("id", order.id);
      return json({ error: "Position create fail: " + (posErr?.message || "unknown") }, 500);
    }

    // ---- 6. Daily stats (trading day counting) ----
    const { data: ds } = await admin.from("daily_stats")
      .select("*").eq("account_id", account_id).eq("trade_date", istDateStr).maybeSingle();
    if (ds) {
      await admin.from("daily_stats").update({ trades_count: ds.trades_count + 1 })
        .eq("account_id", account_id).eq("trade_date", istDateStr);
    } else {
      await admin.from("daily_stats").insert({ account_id, trade_date: istDateStr, trades_count: 1, day_pnl: 0 });
      await admin.from("accounts").update({ trading_days: acct.trading_days + 1 }).eq("id", account_id);
    }

    await admin.from("audit_log").insert({
      account_id, event: "order_filled",
      detail: {
        order_id: order?.id, instrument_id, lots: nLots, fill: fillPrice, ltp, sl: slPrice, target: tgt,
        risk: riskAmt,
      },
    });

    return json({ ok: true, position_id: pos?.id, fill_price: fillPrice, cost, risk: riskAmt });
  } catch (e) {
    console.error(e);
    return json({ error: "Server error: " + e.message }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}