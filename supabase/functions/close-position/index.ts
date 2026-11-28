// ============================================================
// FUNDED NOTE — Edge Function 5: close-position
// Kaam: Position exit @ live LTP → realized P&L → balance/equity update
// → daily loss / max drawdown check → PASS check
// Optional `lots` = partial close (scale-out); omit / full = close all.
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
    const { position_id, reason, lots: closeLotsRaw } = await req.json();

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace("Bearer ", "");
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );
    const { data: { user }, error: uErr } = await admin.auth.getUser(jwt);
    if (uErr || !user) return json({ error: "Login required" }, 401);

    // ---- Position + ownership ----
    const { data: pos } = await admin.from("positions").select("*").eq("id", position_id).single();
    if (!pos || !pos.is_open) return json({ error: "Position nahi mili ya already closed" }, 404);

    const { data: acct } = await admin.from("accounts")
      .select("*").eq("id", pos.account_id).eq("user_id", user.id).single();
    if (!acct) return json({ error: "Unauthorized" }, 403);

    const { data: cfg } = await admin.from("level_config").select("*").eq("level", acct.level).single();
    const LOT_SIZE = cfg.lot_size;

    let closeLots = Number(pos.lots);
    if (closeLotsRaw != null && closeLotsRaw !== "") {
      const n = Math.floor(Number(closeLotsRaw));
      if (!n || n < 1) return json({ error: "Close lots kam se kam 1 hona chahiye" }, 400);
      if (n > pos.lots) return json({ error: `Sirf ${pos.lots} lots open hain` }, 400);
      closeLots = n;
    }
    const isPartial = closeLots < Number(pos.lots);

    // ---- Live exit price ----
    const { data: px } = await admin.from("live_prices").select("*").eq("instrument_id", pos.instrument_id).single();
    if (!px) return json({ error: "Exit price nahi mila, chain refresh karke try karo" }, 400);
    const exitPrice = Number(px.ltp);

    // ---- P&L (closed slice only) ----
    const pnl = Math.round((exitPrice - pos.avg_entry) * closeLots * LOT_SIZE * 100) / 100;
    const totalRealized = Math.round(((Number(pos.realized_pnl) || 0) + pnl) * 100) / 100;

    // ---- Position close / reduce (atomic: only if still open with same lots) ----
    // Prevents double P&L credit from double-clicks or a concurrent cron-monitor close.
    const { data: claimed, error: claimErr } = await admin.from("positions").update(
      isPartial
        ? { lots: Number(pos.lots) - closeLots, realized_pnl: totalRealized }
        : {
          is_open: false, exit_price: exitPrice, realized_pnl: totalRealized,
          exit_reason: reason || "manual", closed_at: new Date().toISOString(),
        },
    ).eq("id", position_id).eq("is_open", true).eq("lots", pos.lots).select("id");
    if (claimErr) return json({ error: "Position update fail: " + claimErr.message }, 500);
    if (!claimed?.length) return json({ error: "Position already closed / modified — refresh karo" }, 409);

    // Atomic balance credit (cron-monitor may be crediting the same account concurrently)
    const { data: nb, error: balErr } = await admin.rpc("add_account_balance", { p_account_id: pos.account_id, p_delta: pnl });
    if (balErr || nb == null) {
      await admin.from("positions").update({
        is_open: true, lots: pos.lots, realized_pnl: pos.realized_pnl ?? null,
        exit_price: null, exit_reason: null, closed_at: null,
      }).eq("id", position_id);
      return json({ error: "Balance update fail, dobara try karo" }, 500);
    }
    let newBalance = Number(nb);

    await admin.from("orders").insert({
      account_id: pos.account_id, instrument_id: pos.instrument_id,
      side: "sell", order_type: "market", lots: closeLots,
      status: "filled", fill_price: exitPrice, market_ltp_at_fill: exitPrice,
      filled_at: new Date().toISOString(),
    });

    // ---- Daily stats update ----
    const ist = new Date(Date.now() + 5.5 * 3600000);
    const istDateStr = ist.toISOString().slice(0, 10);
    const { data: ds } = await admin.from("daily_stats")
      .select("*").eq("account_id", pos.account_id).eq("trade_date", istDateStr).maybeSingle();
    const newDayPnl = (ds?.day_pnl ?? 0) + pnl;
    if (ds) {
      await admin.from("daily_stats").update({ day_pnl: newDayPnl })
        .eq("account_id", pos.account_id).eq("trade_date", istDateStr);
    } else {
      await admin.from("daily_stats").insert({ account_id: pos.account_id, trade_date: istDateStr, day_pnl: pnl, trades_count: 0 });
    }

    // ---- Best day tracking (consistency rule ke liye) ----
    const bestDay = Math.max(acct.best_day_profit ?? 0, newDayPnl);

    // ---- Account update ----
    let status = acct.status;
    let resultReason = acct.result_reason;

    // RULE: Daily loss limit (realized basis) — challenge + funded live
    const dayLoss = acct.day_start_equity - newBalance; // open positions ignore for MVP
    const dayLimit = acct.initial_balance * (cfg.daily_loss_pct / 100);
    const wasLive = status === "active" || status === "funded";
    if (dayLoss >= dayLimit && wasLive) {
      status = "failed";
      resultReason = `Daily Loss Limit breach: aaj ka loss ₹${dayLoss.toFixed(0)} >= limit ₹${dayLimit.toFixed(0)} (${cfg.daily_loss_pct}% of ₹${acct.initial_balance})`;
    }

    // RULE: Max drawdown
    const dd = acct.initial_balance - newBalance;
    const ddLimit = acct.initial_balance * (cfg.max_drawdown_pct / 100);
    if (dd >= ddLimit && wasLive) {
      status = "failed";
      resultReason = `Max Drawdown breach: total drawdown ₹${dd.toFixed(0)} >= limit ₹${ddLimit.toFixed(0)} (${cfg.max_drawdown_pct}%)`;
    }

    // RULE: PASS check (challenge phase only)
    const profit = newBalance - acct.initial_balance;
    const target = acct.initial_balance * (cfg.profit_target_pct / 100);
    let passed = false;
    const { count: stillOpenCount } = await admin.from("positions")
      .select("id", { count: "exact", head: true })
      .eq("account_id", pos.account_id).eq("is_open", true);
    // Pass only when flat — otherwise remaining positions would be orphaned on a passed account.
    if (acct.phase === "challenge" && status === "active" && profit >= target && !stillOpenCount) {
      // Trading days + consistency
      const tradingDaysOk = acct.trading_days >= cfg.min_trading_days;
      const consistencyOk = bestDay <= profit * (cfg.consistency_max_day_pct / 100) || profit <= 0;
      if (tradingDaysOk && consistencyOk) {
        status = "passed"; passed = true;
        resultReason = `PASS ✅ Profit ₹${profit.toFixed(0)} >= target ₹${target.toFixed(0)}, ${acct.trading_days} trading days, consistency OK`;
      }
      // warna active rehta hai — aur din trade karne padenge
    }

    // ---- Rule breach pe baaki open positions bhi band karo (P&L balance mein add) ----
    if (status === "failed") {
      const { data: others } = await admin.from("positions")
        .select("id, instrument_id, avg_entry, lots, realized_pnl").eq("account_id", pos.account_id).eq("is_open", true);
      for (const o of others ?? []) {
        const { data: opx } = await admin.from("live_prices").select("ltp").eq("instrument_id", o.instrument_id).maybeSingle();
        const oExit = Number(opx?.ltp ?? o.avg_entry);
        const oPnl = Math.round((oExit - o.avg_entry) * o.lots * LOT_SIZE * 100) / 100;
        const { data: oc } = await admin.from("positions").update({
          is_open: false, exit_price: oExit,
          realized_pnl: Math.round(((Number(o.realized_pnl) || 0) + oPnl) * 100) / 100,
          exit_reason: "rule_breach", closed_at: new Date().toISOString(),
        }).eq("id", o.id).eq("is_open", true).select("id");
        if (!oc?.length) continue;
        const { data: ob } = await admin.rpc("add_account_balance", { p_account_id: pos.account_id, p_delta: oPnl });
        if (ob != null) newBalance = Number(ob);
        await admin.from("orders").insert({
          account_id: pos.account_id, instrument_id: o.instrument_id,
          side: "sell", order_type: "market", lots: o.lots,
          status: "filled", fill_price: oExit, market_ltp_at_fill: oExit,
          filled_at: new Date().toISOString(),
        });
      }
      await admin.from("audit_log").insert({
        account_id: pos.account_id, event: "account_failed", detail: { reason: resultReason },
      });
    }

    await admin.from("accounts").update({
      equity: newBalance,
      best_day_profit: bestDay, status, result_reason: resultReason,
    }).eq("id", pos.account_id);

    // ---- PASS → Funded account auto-create 🎉 (once — skip if a funded child already exists) ----
    if (passed) {
      const { data: existingFunded } = await admin.from("accounts")
        .select("id").eq("parent_account_id", acct.id).limit(1);
      if (existingFunded?.length) passed = false;
    }
    if (passed) {
      await admin.from("accounts").insert({
        user_id: acct.user_id, level: acct.level, phase: "funded", status: "funded",
        initial_balance: acct.initial_balance, balance: acct.initial_balance,
        equity: acct.initial_balance, day_start_equity: acct.initial_balance,
        parent_account_id: acct.id,
      });
      await admin.from("audit_log").insert({
        account_id: pos.account_id, event: "challenge_passed_funded_created",
        detail: { profit, target, trading_days: acct.trading_days },
      });
    }

    await admin.from("audit_log").insert({
      account_id: pos.account_id, event: isPartial ? "position_partial_close" : "position_closed",
      detail: {
        position_id, exit: exitPrice, pnl, reason: reason || "manual",
        lots_closed: closeLots, remaining: isPartial ? Number(pos.lots) - closeLots : 0,
      },
    });

    return json({
      ok: true,
      exit_price: exitPrice,
      pnl,
      new_balance: newBalance,
      account_status: status,
      passed,
      lots_closed: closeLots,
      partial: isPartial,
      remaining_lots: isPartial ? Number(pos.lots) - closeLots : 0,
    });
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
