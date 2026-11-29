import { v2Disabled } from "../_shared/v2-guard.ts";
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
  const __off = v2Disabled(req, "close-position"); if (__off) return __off;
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
    const closedAt = new Date().toISOString();

    // Close/reduce position + credit balance in one DB transaction.
    // null → already closed/resized (double click, concurrent cron-monitor).
    const { data: nb, error: closeErr } = await admin.rpc("close_position_atomic", {
      p_position_id: position_id, p_expected_lots: Number(pos.lots), p_close_lots: closeLots,
      p_exit_price: exitPrice, p_pnl: pnl, p_reason: reason || "manual",
    });
    if (closeErr) return json({ error: "Position close fail: " + closeErr.message }, 500);
    if (nb == null) return json({ error: "Position already closed / modified — refresh karo" }, 409);
    const newBalance = Number(nb);

    const [orderInsRes] = await Promise.all([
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
    const { count: stillOpenCount } = await admin.from("positions")
      .select("id", { count: "exact", head: true })
      .eq("account_id", pos.account_id).eq("is_open", true);
    // Concurrent closes (Exit All): only the close that settled last judges the pass, on the final balance.
    let settledLast = !stillOpenCount;
    if (settledLast) {
      const { data: finalAcct } = await admin.from("accounts").select("balance").eq("id", pos.account_id).maybeSingle();
      settledLast = !!finalAcct && Number(finalAcct.balance) === newBalance;
    }
    // Pass only when flat — otherwise remaining positions would be orphaned on a passed account.
    if (acct.phase === "challenge" && status === "active" && profit >= target && settledLast) {
      const tradingDaysOk = acct.trading_days >= cfg.min_trading_days;
      const consistencyOk = bestDay <= profit * (cfg.consistency_max_day_pct / 100) || profit <= 0;
      if (tradingDaysOk && consistencyOk) {
        status = "passed";
        passed = true;
        resultReason =
          `PASS ✅ Profit ₹${profit.toFixed(0)} >= target ₹${target.toFixed(0)}, ${acct.trading_days} trading days, consistency OK`;
      }
    }

    // Write status only when this close changed it, so a concurrent close's pass/fail isn't reverted with a stale value.
    const acctUpdate: Record<string, unknown> = { equity: newBalance, best_day_profit: bestDay };
    if (status !== acct.status) {
      acctUpdate.status = status;
      acctUpdate.result_reason = resultReason;
    }
    await admin.from("accounts").update(acctUpdate).eq("id", pos.account_id);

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
        const { data: existingFunded } = await admin.from("accounts")
          .select("id").eq("parent_account_id", acct.id).limit(1);
        if (existingFunded?.length) passed = false;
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
        // Leftovers that fail here (no quote / concurrent resize) are swept by cron-monitor.
        for (const o of others ?? []) {
          const { data: opx } = await admin.from("live_prices").select("ltp").eq("instrument_id", o.instrument_id)
            .maybeSingle();
          const oExit = Number(opx?.ltp);
          if (!Number.isFinite(oExit) || oExit <= 0) continue;
          let lots = Number(o.lots);
          for (let attempt = 0; attempt < 3 && lots > 0; attempt++) {
            const { netPnl: oPnl } = netRealizedPnl(Number(o.avg_entry), oExit, lots, LOT_SIZE);
            const { data: ob, error: oErr } = await admin.rpc("close_position_atomic", {
              p_position_id: o.id, p_expected_lots: lots, p_close_lots: lots,
              p_exit_price: oExit, p_pnl: oPnl, p_reason: "rule_breach",
            });
            if (oErr) { console.error("breach close failed", o.id, oErr); break; }
            if (ob != null) {
              await admin.from("orders").insert({
                account_id: pos.account_id, instrument_id: o.instrument_id, side: "sell", order_type: "market",
                lots, status: "filled", fill_price: oExit, market_ltp_at_fill: oExit, filled_at: new Date().toISOString(),
              });
              break;
            }
            const { data: fresh } = await admin.from("positions").select("lots, is_open").eq("id", o.id).maybeSingle();
            lots = fresh?.is_open ? Number(fresh.lots) : 0;
          }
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
