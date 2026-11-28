// ============================================================
// FUNDED NOTE — Edge Function 6: cron-monitor
// Har MINUTE market hours mein chalta hai (pg_cron se). Kaam:
//   1. Live prices refresh (get-chain ko internally call karke)
//   2. Har open position: SL hit? Target hit? → auto-close
//   3. Har account: equity update + Daily Loss / Max Drawdown breach → FAIL + sab band
//   4. 3:20 PM IST ke baad: SAB positions auto square-off
// Deploy: verify JWT = OFF (cron call karta hai) — security CRON_SECRET header se
// Secrets needed: CRON_SECRET (koi bhi strong random string)
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  try {
    // ---- Security: sirf cron hi call kar sake ----
    const secret = req.headers.get("x-cron-secret");
    if (secret !== Deno.env.get("CRON_SECRET")) {
      return new Response("unauthorized", { status: 401 });
    }

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    // ---- IST time ----
    const ist = new Date(Date.now() + 5.5 * 3600000);
    const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    const day = ist.getUTCDay();
    if (day === 0 || day === 6) return new Response("weekend", { status: 200 });
    if (mins < 555 || mins > 935) return new Response("market closed", { status: 200 }); // 9:15–15:35
    const isSquareOffTime = mins >= 920; // 15:20 IST

    // Heartbeat for cron-watchdog (live_prices alone can be kept fresh by open terminals)
    await admin.from("app_config").upsert({
      key: "cron_monitor_heartbeat",
      value: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    // ---- 1. Prices refresh (get-chain ko service key se call) ----
    try {
      await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/get-chain`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: "{}",
      });
    } catch (e) { console.error("chain refresh fail:", e); }

    // ---- 2. Sab open positions + unke accounts lao ----
    const { data: positions } = await admin.from("positions")
      .select("*").eq("is_open", true);
    if (!positions?.length && !isSquareOffTime) return new Response("no open positions", { status: 200 });

    const acctIds = [...new Set((positions ?? []).map(p => p.account_id))];
    const { data: accounts } = await admin.from("accounts").select("*").in("id", acctIds.length ? acctIds : ["00000000-0000-0000-0000-000000000000"]);
    const { data: cfgs } = await admin.from("level_config").select("*");
    const { data: pxRows } = await admin.from("live_prices").select("*");
    const px = new Map((pxRows ?? []).map(r => [r.instrument_id, Number(r.ltp)]));
    const cfgOf = (lvl: number) => (cfgs ?? []).find(c => c.level === lvl);

    const closed: string[] = [];

    // ---- Helper: ek position close karo ----
    async function closePosition(p: any, acct: any, exitPrice: number, reason: string) {
      const LOT = Number(cfgOf(acct.level)?.lot_size ?? 65);
      const pnl = Math.round((exitPrice - p.avg_entry) * p.lots * LOT * 100) / 100;
      // One DB transaction: close + credit. null → trader (close-position) already closed/resized it.
      const { data: nb, error: closeErr } = await admin.rpc("close_position_atomic", {
        p_position_id: p.id, p_expected_lots: Number(p.lots), p_close_lots: Number(p.lots),
        p_exit_price: exitPrice, p_pnl: pnl, p_reason: reason,
      });
      if (closeErr) console.error("close_position_atomic failed", p.id, closeErr);
      if (closeErr || nb == null) return;
      acct.balance = Number(nb);
      await admin.from("orders").insert({
        account_id: p.account_id, instrument_id: p.instrument_id,
        side: "sell", order_type: "market", lots: p.lots,
        status: "filled", fill_price: exitPrice, market_ltp_at_fill: exitPrice,
        filled_at: new Date().toISOString(),
      });
      const dateStr = ist.toISOString().slice(0, 10);
      const { data: ds } = await admin.from("daily_stats")
        .select("*").eq("account_id", p.account_id).eq("trade_date", dateStr).maybeSingle();
      if (ds) await admin.from("daily_stats").update({ day_pnl: (ds.day_pnl ?? 0) + pnl }).eq("account_id", p.account_id).eq("trade_date", dateStr);
      else await admin.from("daily_stats").insert({ account_id: p.account_id, trade_date: dateStr, day_pnl: pnl, trades_count: 0 });
      closed.push(`${p.id.slice(0,8)}:${reason}:${pnl}`);
      await admin.from("audit_log").insert({ account_id: p.account_id, event: "auto_close", detail: { position: p.id, exit: exitPrice, pnl, reason } });
    }

    // ---- 3. Position-level checks (SL / Target / Square-off) ----
    for (const p of positions ?? []) {
      const acct = (accounts ?? []).find(a => a.id === p.account_id);
      if (!acct) continue;
      const ltp = px.get(p.instrument_id);
      if (ltp === undefined || ltp <= 0) continue;
      if (isSquareOffTime) { await closePosition(p, acct, ltp, "auto_squareoff"); continue; }
      if (p.sl_price != null && Number(p.sl_price) > 0 && ltp <= Number(p.sl_price)) { await closePosition(p, acct, ltp, "sl_hit"); continue; }
      if (p.target_price && ltp >= Number(p.target_price)) { await closePosition(p, acct, ltp, "target_hit"); continue; }
    }

    // ---- 4. Account-level checks (equity, daily loss, drawdown, pass) ----
    for (const acct of accounts ?? []) {
      const cfg = cfgOf(acct.level); if (!cfg) continue;
      // Re-read: close-position may have credited P&L since the snapshot.
      const { data: freshAcct } = await admin.from("accounts").select("balance").eq("id", acct.id).single();
      if (freshAcct) acct.balance = Number(freshAcct.balance);
      const LOT = cfg.lot_size;
      const { data: stillOpen } = await admin.from("positions")
        .select("*").eq("account_id", acct.id).eq("is_open", true);
      const unrealized = (stillOpen ?? []).reduce((s, p) => {
        const l = px.get(p.instrument_id); return l ? s + (l - p.avg_entry) * p.lots * LOT : s;
      }, 0);
      const equity = acct.balance + unrealized;

      let status = acct.status, reason = acct.result_reason;
      const wasLive = status === "active" || status === "funded";

      // Daily loss (equity-based — asli prop firm style)
      const dayLoss = acct.day_start_equity - equity;
      const dayLim = acct.initial_balance * (cfg.daily_loss_pct / 100);
      if (wasLive && dayLoss >= dayLim) {
        status = "failed";
        reason = `Daily Loss Limit breach: intraday loss ₹${dayLoss.toFixed(0)} >= ₹${dayLim.toFixed(0)} (${cfg.daily_loss_pct}%)`;
      }
      // Max drawdown
      const dd = acct.initial_balance - equity;
      const ddLim = acct.initial_balance * (cfg.max_drawdown_pct / 100);
      if (wasLive && dd >= ddLim) {
        status = "failed";
        reason = `Max Drawdown breach: ₹${dd.toFixed(0)} >= ₹${ddLim.toFixed(0)} (${cfg.max_drawdown_pct}%)`;
      }

      // Breach → sab positions band (also sweeps leftovers on already-failed accounts)
      if (status === "failed" && (wasLive || stillOpen?.length)) {
        for (const p of stillOpen ?? []) {
          const quoted = px.get(p.instrument_id);
          // Leftover sweep waits for a real quote rather than booking a fake zero-P&L exit.
          if (!wasLive && !(quoted && quoted > 0)) continue;
          const l = quoted ?? p.avg_entry;
          await closePosition(p, acct, l, "rule_breach");
        }
        if (wasLive) await admin.from("audit_log").insert({ account_id: acct.id, event: "account_failed", detail: { reason } });
      }

      // PASS → funded when challenge is flat and targets met
      let passed = false;
      if (acct.phase === "challenge" && status === "active") {
        const { data: openNow } = await admin.from("positions")
          .select("id").eq("account_id", acct.id).eq("is_open", true);
        if (!(openNow?.length)) {
          const profit = acct.balance - acct.initial_balance;
          const target = acct.initial_balance * (cfg.profit_target_pct / 100);
          const tradingDaysOk = (acct.trading_days ?? 0) >= cfg.min_trading_days;
          const consistencyOk =
            (acct.best_day_profit ?? 0) <= profit * (cfg.consistency_max_day_pct / 100) || profit <= 0;
          if (profit >= target && tradingDaysOk && consistencyOk) {
            status = "passed";
            passed = true;
            reason = `PASS ✅ Profit ₹${profit.toFixed(0)} >= target ₹${target.toFixed(0)}, ${acct.trading_days} trading days, consistency OK`;
          }
        }
      }

      await admin.from("accounts").update({
        equity: acct.balance + ((status === "failed" || status === "passed") ? 0 : unrealized),
        status,
        result_reason: reason,
      }).eq("id", acct.id);

      if (passed) {
        const { data: existingFunded } = await admin.from("accounts")
          .select("id").eq("parent_account_id", acct.id).limit(1);
        if (existingFunded?.length) passed = false;
      }
      if (passed) {
        const profit = acct.balance - acct.initial_balance;
        const target = acct.initial_balance * (cfg.profit_target_pct / 100);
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
          account_id: acct.id,
          event: "challenge_passed_funded_created",
          detail: { profit, target, trading_days: acct.trading_days, via: "cron-monitor" },
        });
      }
    }

    return new Response(JSON.stringify({ ok: true, closed, squareOff: isSquareOffTime }), { status: 200 });
  } catch (e) {
    console.error(e);
    return new Response("error: " + e.message, { status: 500 });
  }
});