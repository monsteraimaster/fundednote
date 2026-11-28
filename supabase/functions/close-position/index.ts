// ============================================================
// FUNDED NOTE — Edge Function 5: close-position (fast path)
// Parallel reads; return after balance update; breach mop-up in bg
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";
import { checkAndFailTradeCluster } from "../_shared/trade-cluster.ts";
import { netRealizedPnl } from "../_shared/trade-commission.ts";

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
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const { position_id, reason, lots: closeLotsRaw } = await req.json();

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace("Bearer ", "");
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data: { user }, error: uErr } = await admin.auth.getUser(jwt);
    if (uErr || !user) return json({ error: "Login required" }, 401);

    const { data: pos } = await admin.from("positions").select("*").eq("id", position_id).single();
    if (!pos || !pos.is_open) return json({ error: "Position nahi mili ya already closed" }, 404);

    const [acctRes, pxRes] = await Promise.all([
      admin.from("accounts").select("*").eq("id", pos.account_id).eq("user_id", user.id).single(),
      admin.from("live_prices").select("*").eq("instrument_id", pos.instrument_id).single(),
    ]);

    const acct = acctRes.data;
    if (!acct) return json({ error: "Unauthorized" }, 403);

    const { data: cfg } = await admin.from("level_config").select("*").eq("level", acct.level).single();
    if (!cfg) return json({ error: "Level config nahi mila" }, 500);
    const LOT_SIZE = cfg.lot_size;

    let closeLots = Number(pos.lots);
    if (closeLotsRaw != null && closeLotsRaw !== "") {
      const n = Math.floor(Number(closeLotsRaw));
      if (!n || n < 1) return json({ error: "Close lots kam se kam 1 hona chahiye" }, 400);
      if (n > pos.lots) return json({ error: `Sirf ${pos.lots} lots open hain` }, 400);
      closeLots = n;
    }
    const isPartial = closeLots < Number(pos.lots);

    const px = pxRes.data;
    if (!px) return json({ error: "Exit price nahi mila, chain refresh karke try karo" }, 400);
    const exitPrice = Number(px.ltp);

    const { netPnl: pnl } = netRealizedPnl(Number(pos.avg_entry), exitPrice, closeLots, LOT_SIZE);
    const newBalance = acct.balance + pnl;
    const closedAt = new Date().toISOString();

    const posUpdate = isPartial
      ? admin.from("positions").update({ lots: Number(pos.lots) - closeLots }).eq("id", position_id)
      : admin.from("positions").update({
        is_open: false,
        exit_price: exitPrice,
        realized_pnl: pnl,
        exit_reason: reason || "manual",
        closed_at: closedAt,
      }).eq("id", position_id);

    const [posUpRes, orderInsRes] = await Promise.all([
      posUpdate,
      admin.from("orders").insert({
        account_id: pos.account_id,
        instrument_id: pos.instrument_id,
        side: "sell",
        order_type: "market",
        lots: closeLots,
        status: "filled",
        fill_price: exitPrice,
        market_ltp_at_fill: exitPrice,
        filled_at: closedAt,
      }),
    ]);
    if (posUpRes.error) return json({ error: "Exit save fail: " + posUpRes.error.message }, 500);
    if (orderInsRes.error) console.error("sell order insert", orderInsRes.error);

    const ist = new Date(Date.now() + 5.5 * 3600000);
    const istDateStr = ist.toISOString().slice(0, 10);

    const { data: ds } = await admin.from("daily_stats")
      .select("*").eq("account_id", pos.account_id).eq("trade_date", istDateStr).maybeSingle();
    const newDayPnl = (ds?.day_pnl ?? 0) + pnl;
    const bestDay = Math.max(acct.best_day_profit ?? 0, newDayPnl);

    let status = acct.status;
    let resultReason = acct.result_reason;

    const dayLoss = acct.day_start_equity - newBalance;
    const dayPct = Number(acct.daily_loss_pct ?? cfg.daily_loss_pct);
    const dayLimit = acct.initial_balance * (dayPct / 100);
    const wasLive = status === "active" || status === "funded";
    if (dayLoss >= dayLimit && wasLive) {
      status = "failed";
      resultReason =
        `Daily Loss Limit breach: aaj ka loss ₹${dayLoss.toFixed(0)} >= limit ₹${dayLimit.toFixed(0)} (${dayPct}% of ₹${acct.initial_balance})`;
    }

    const dd = acct.initial_balance - newBalance;
    const ddPct = Number(acct.max_drawdown_pct ?? cfg.max_drawdown_pct);
    const ddLimit = acct.initial_balance * (ddPct / 100);
    if (dd >= ddLimit && wasLive) {
      status = "failed";
      resultReason =
        `Max Drawdown breach: total drawdown ₹${dd.toFixed(0)} >= limit ₹${ddLimit.toFixed(0)} (${ddPct}%)`;
    }

    const profit = newBalance - acct.initial_balance;
    const target = acct.initial_balance * (cfg.profit_target_pct / 100);
    let passed = false;
    if (acct.phase === "challenge" && status === "active" && profit >= target) {
      const tradingDaysOk = acct.trading_days >= cfg.min_trading_days;
      const consistencyOk = bestDay <= profit * (cfg.consistency_max_day_pct / 100) || profit <= 0;
      if (tradingDaysOk && consistencyOk) {
        status = "passed";
        passed = true;
        resultReason =
          `PASS ✅ Profit ₹${profit.toFixed(0)} >= target ₹${target.toFixed(0)}, ${acct.trading_days} trading days, consistency OK`;
      }
    }

    await admin.from("accounts").update({
      balance: newBalance,
      equity: newBalance,
      best_day_profit: bestDay,
      status,
      result_reason: resultReason,
    }).eq("id", pos.account_id);

    // Copy/news cluster: ≥3 traders same instrument sell within 20s → fail
    let clusterSelfFailed = false;
    let clusterReason: string | null = null;
    if (status !== "failed" && status !== "passed") {
      const cluster = await checkAndFailTradeCluster(admin, {
        accountId: pos.account_id,
        instrumentId: pos.instrument_id,
        side: "sell",
        filledAt: closedAt,
      });
      if (cluster.self_failed) {
        status = "failed";
        resultReason = cluster.reason;
        clusterSelfFailed = true;
        clusterReason = cluster.reason;
      }
    }

    waitUntil((async () => {
      if (ds) {
        await admin.from("daily_stats").update({ day_pnl: newDayPnl })
          .eq("account_id", pos.account_id).eq("trade_date", istDateStr);
      } else {
        await admin.from("daily_stats").insert({
          account_id: pos.account_id, trade_date: istDateStr, day_pnl: pnl, trades_count: 0,
        });
      }

      if (passed) {
        await admin.from("accounts").insert({
          user_id: acct.user_id,
          level: acct.level,
          phase: "funded",
          status: "funded",
          initial_balance: acct.initial_balance,
          balance: acct.initial_balance,
          equity: acct.initial_balance,
          day_start_equity: acct.initial_balance,
          parent_account_id: acct.id,
        });
        await admin.from("audit_log").insert({
          account_id: pos.account_id,
          event: "challenge_passed_funded_created",
          detail: { profit, target, trading_days: acct.trading_days },
        });
      }

      if (status === "failed" && !clusterSelfFailed) {
        const { data: others } = await admin.from("positions")
          .select("id, instrument_id, avg_entry, lots").eq("account_id", pos.account_id).eq("is_open", true);
        for (const o of others ?? []) {
          const { data: opx } = await admin.from("live_prices").select("ltp").eq("instrument_id", o.instrument_id)
            .single();
          const oExit = Number(opx?.ltp ?? o.avg_entry);
          const { netPnl: oPnl } = netRealizedPnl(Number(o.avg_entry), oExit, Number(o.lots), LOT_SIZE);
          await admin.from("positions").update({
            is_open: false,
            exit_price: oExit,
            realized_pnl: oPnl,
            exit_reason: "rule_breach",
            closed_at: new Date().toISOString(),
          }).eq("id", o.id);
        }
        await admin.from("audit_log").insert({
          account_id: pos.account_id,
          event: "account_failed",
          detail: { reason: resultReason },
        });
      }

      await admin.from("audit_log").insert({
        account_id: pos.account_id,
        event: isPartial ? "position_partial_close" : "position_closed",
        detail: {
          position_id,
          exit: exitPrice,
          pnl,
          reason: reason || "manual",
          lots_closed: closeLots,
          remaining: isPartial ? Number(pos.lots) - closeLots : 0,
          cluster_fail: clusterSelfFailed,
        },
      });
    })());

    return json({
      ok: true,
      exit_price: exitPrice,
      pnl,
      new_balance: newBalance,
      account_status: status,
      result_reason: resultReason,
      passed,
      lots_closed: closeLots,
      partial: isPartial,
      remaining_lots: isPartial ? Number(pos.lots) - closeLots : 0,
      cluster_fail: clusterSelfFailed,
      cluster_reason: clusterReason,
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
