import { v2Disabled } from "../_shared/v2-guard.ts";
// ============================================================
// FUNDED NOTE — Edge Function 4: place-order (fast path)
// Parallel DB reads + critical writes only before response
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";
import { checkAndFailTradeCluster } from "../_shared/trade-cluster.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function waitUntil(p: Promise<unknown>) {
  try {
    // @ts-ignore Supabase EdgeRuntime
    if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) {
      // @ts-ignore
      EdgeRuntime.waitUntil(p);
      return;
    }
  } catch (_) { /* ignore */ }
  p.catch((e) => console.error("bg task", e));
}

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "place-order"); if (__off) return __off;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const { account_id, instrument_id, lots, sl_price, target_price } = await req.json();

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace("Bearer ", "");
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data: { user }, error: uErr } = await admin.auth.getUser(jwt);
    if (uErr || !user) return json({ error: "Login required" }, 401);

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

    // Parallel: config + instrument + price + open premium
    const [cfgRes, instRes, pxRes, openRes] = await Promise.all([
      admin.from("level_config").select("*").eq("level", acct.level).single(),
      admin.from("instruments").select("*").eq("id", instrument_id).single(),
      admin.from("live_prices").select("*").eq("instrument_id", instrument_id).single(),
      admin.from("positions").select("lots, avg_entry").eq("account_id", account_id).eq("is_open", true),
    ]);

    const cfg = cfgRes.data;
    if (!cfg) return json({ error: "Level config nahi mila" }, 500);
    const LOT_SIZE = cfg.lot_size;

    const now = new Date();
    const ist = new Date(now.getTime() + 5.5 * 3600000);
    const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    const day = ist.getUTCDay();
    if (day === 0 || day === 6) return json({ error: "Market band hai (weekend)" }, 400);
    if (mins < 555 || mins > 920) {
      return json({ error: "Market hours: 9:15 AM – 3:20 PM IST (naye orders 3:20 tak)" }, 400);
    }

    const inst = instRes.data;
    if (!inst) return json({ error: "Invalid instrument. Chain refresh karo." }, 400);

    const px = pxRes.data;
    if (!px) return json({ error: "Price nahi mila. Chain refresh karo." }, 400);
    const priceAge = Date.now() - new Date(px.updated_at).getTime();
    if (priceAge > 180000) return json({ error: "Price stale hai (3 min+ purana). Chain refresh karo." }, 400);
    const ltp = Number(px.ltp);
    if (ltp <= 0) return json({ error: "Is strike pe price zero hai, trade nahi ho sakta" }, 400);

    const nLots = Math.floor(Number(lots));
    const sl = Number(sl_price);
    const tgtRaw = target_price != null && target_price !== "" ? Number(target_price) : null;
    if (tgtRaw !== null && !(Number.isFinite(tgtRaw) && tgtRaw >= 0)) {
      return json({ error: "Target price invalid hai" }, 400);
    }
    const tgt = tgtRaw ? tgtRaw : null;

    if (!nLots || nLots < 1) return json({ error: "Lots kam se kam 1 hona chahiye" }, 400);

    const istDateStr = ist.toISOString().slice(0, 10);
    const isExpiryDay = inst.expiry === istDateStr;
    const maxLots = isExpiryDay ? Math.max(1, Math.floor(cfg.max_lots / 2)) : cfg.max_lots;
    if (nLots > maxLots) {
      return json({
        error: isExpiryDay
          ? `Expiry day pe max ${maxLots} lot allowed (normal ka 50%)`
          : `Level ${acct.level} pe max ${cfg.max_lots} lots per trade`,
      }, 400);
    }
    if (isExpiryDay && mins > 870) {
      return json({ error: "Expiry day pe 2:30 PM ke baad nayi position allowed nahi" }, 400);
    }

    const hasSl = Number.isFinite(sl) && sl > 0;
    if (hasSl && sl >= ltp) return json({ error: `SL (${sl}) LTP (${ltp}) se neeche hona chahiye` }, 400);
    if (tgt !== null && Number.isFinite(tgt) && tgt > 0 && tgt <= ltp) {
      return json({ error: `Target (${tgt}) LTP (${ltp}) se upar hona chahiye` }, 400);
    }
    const slPrice = hasSl ? sl : 0;
    const tgtPrice = tgt !== null && Number.isFinite(tgt) && tgt > 0 ? tgt : null;

    const cost = ltp * nLots * LOT_SIZE;
    const openPos = openRes.data ?? [];
    const openPremium = openPos.reduce((s, p) => s + p.avg_entry * p.lots * LOT_SIZE, 0);
    const maxPremium = Number(acct.balance) * (Number(cfg.max_open_premium_pct ?? 100) / 100);
    if (openPremium + cost > maxPremium + 0.01) {
      return json({
        error: `Balance kam hai: open + new = ₹${(openPremium + cost).toFixed(0)} > ₹${maxPremium.toFixed(0)}`,
      }, 400);
    }
    if (cost > acct.balance) return json({ error: "Balance kam hai is trade ke liye" }, 400);

    const riskAmt = hasSl ? (ltp - sl) * nLots * LOT_SIZE : 0;
    const fillPrice = Math.round(ltp * 1.0005 * 20) / 20;
    const filledAt = new Date().toISOString();

    // Parallel critical writes
    const [orderRes, posRes] = await Promise.all([
      admin.from("orders").insert({
        account_id,
        instrument_id,
        side: "buy",
        order_type: "market",
        lots: nLots,
        sl_price: slPrice,
        target_price: tgtPrice,
        status: "filled",
        fill_price: fillPrice,
        market_ltp_at_fill: ltp,
        filled_at: filledAt,
      }).select("id").single(),
      admin.from("positions").insert({
        account_id,
        instrument_id,
        lots: nLots,
        avg_entry: fillPrice,
        sl_price: slPrice,
        target_price: tgtPrice,
        is_open: true,
      }).select("id, account_id, instrument_id, lots, avg_entry, sl_price, target_price, is_open, opened_at").single(),
    ]);

    if (orderRes.error) return json({ error: "Order save fail: " + orderRes.error.message }, 500);
    const pos = posRes.data;
    if (posRes.error || !pos) {
      return json({ error: "Position create fail: " + (posRes.error?.message || "unknown") }, 500);
    }

    // Non-blocking bookkeeping + copy/news cluster guard
    waitUntil((async () => {
      const { data: ds } = await admin.from("daily_stats")
        .select("*").eq("account_id", account_id).eq("trade_date", istDateStr).maybeSingle();
      if (ds) {
        await admin.from("daily_stats").update({ trades_count: ds.trades_count + 1 })
          .eq("account_id", account_id).eq("trade_date", istDateStr);
      } else {
        await admin.from("daily_stats").insert({
          account_id, trade_date: istDateStr, trades_count: 1, day_pnl: 0,
        });
        await admin.from("accounts").update({ trading_days: acct.trading_days + 1 }).eq("id", account_id);
      }
      await admin.from("audit_log").insert({
        account_id,
        event: "order_filled",
        detail: {
          order_id: orderRes.data?.id,
          instrument_id,
          lots: nLots,
          fill: fillPrice,
          ltp,
          sl: slPrice,
          target: tgtPrice,
          risk: riskAmt,
        },
      });
    })());

    // Enforce copy/news ban before response so trader sees fail reason immediately
    const cluster = await checkAndFailTradeCluster(admin, {
      accountId: account_id,
      instrumentId: instrument_id,
      side: "buy",
      filledAt,
    });

    return json({
      ok: true,
      position_id: pos.id,
      fill_price: fillPrice,
      cost,
      risk: riskAmt,
      lots: nLots,
      instrument_id,
      position: pos,
      account_status: cluster.self_failed ? "failed" : acct.status,
      result_reason: cluster.self_failed ? cluster.reason : null,
      cluster_fail: cluster.triggered && cluster.self_failed,
    });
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
