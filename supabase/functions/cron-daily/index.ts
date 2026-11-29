import { v2Disabled } from "../_shared/v2-guard.ts";
// ============================================================
// FUNDED NOTE — Edge Function 7: cron-daily
// Roz subah 8:50 AM IST chalta hai (market se pehle). Kaam:
//   1. Sab active accounts ka day_start_equity reset (naya din, fresh daily loss limit)
//   2. 5 din poore + target nahi hua → challenge FAIL (time expired)
//   3. PASS-pending check: target hit hai lekin 5 din nahi hue the — ab din poore hue toh PASS
// Deploy: verify JWT = OFF — security CRON_SECRET header se
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "cron-daily"); if (__off) return __off;
  try {
    const secret = req.headers.get("x-cron-secret");
    if (secret !== Deno.env.get("CRON_SECRET")) {
      return new Response("unauthorized", { status: 401 });
    }

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { data: accounts } = await admin.from("accounts")
      .select("*").in("status", ["active", "funded"]);
    const { data: cfgs } = await admin.from("level_config").select("*");
    const cfgOf = (lvl: number) => (cfgs ?? []).find(c => c.level === lvl);
    const now = new Date();
    const results: string[] = [];

    for (const acct of accounts ?? []) {
      const cfg = cfgOf(acct.level); if (!cfg) continue;

      // ---- 1. Day reset ----
      let update: Record<string, unknown> = {
        day_start_equity: acct.balance,
        equity: acct.balance,
      };

      // ---- 2. Challenge expiry check ----
      if (acct.phase === "challenge" && acct.status === "active" && acct.expires_at) {
        const expired = new Date(acct.expires_at) < now;
        const profit = acct.balance - acct.initial_balance;
        const target = acct.initial_balance * (cfg.profit_target_pct / 100);

        if (expired && profit < target) {
          update.status = "failed";
          update.result_reason = `Challenge expired: 5 din mein target ₹${target.toFixed(0)} hit nahi hua (profit: ₹${profit.toFixed(0)})`;
          await admin.from("audit_log").insert({ account_id: acct.id, event: "account_expired", detail: { profit, target } });
          results.push(`${acct.id.slice(0,8)}: expired`);
        }

        // ---- 3. Delayed PASS check (target ho gaya tha, din kam the) ----
        if (!update.status && profit >= target
            && acct.trading_days >= cfg.min_trading_days
            && (acct.best_day_profit ?? 0) <= profit * (cfg.consistency_max_day_pct / 100)) {
          update.status = "passed";
          update.result_reason = `PASS ✅ Profit ₹${profit.toFixed(0)} >= target ₹${target.toFixed(0)}, ${acct.trading_days} trading days, consistency OK`;
          // Funded account auto-create (once)
          const { data: existingFunded } = await admin.from("accounts")
            .select("id").eq("parent_account_id", acct.id).limit(1);
          if (!existingFunded?.length) {
            await admin.from("accounts").insert({
              user_id: acct.user_id, level: acct.level, phase: "funded", status: "funded",
              initial_balance: acct.initial_balance, balance: acct.initial_balance,
              equity: acct.initial_balance, day_start_equity: acct.initial_balance,
              parent_account_id: acct.id,
            });
            await admin.from("audit_log").insert({ account_id: acct.id, event: "challenge_passed_funded_created", detail: { profit, target } });
          }
          results.push(`${acct.id.slice(0,8)}: PASSED 🎉`);
        }

        // ---- 4. Expired but pass conditions (days / consistency) not met → FAIL ----
        // Warna target-hit-but-not-passed challenge hamesha "active" reh jata.
        if (!update.status && expired) {
          update.status = "failed";
          update.result_reason = `Challenge expired: target hit but pass conditions not met (trading days ${acct.trading_days}/${cfg.min_trading_days} or consistency)`;
          await admin.from("audit_log").insert({ account_id: acct.id, event: "account_expired", detail: { profit, target, trading_days: acct.trading_days } });
          results.push(`${acct.id.slice(0,8)}: expired (conditions)`);
        }
      }

      await admin.from("accounts").update(update).eq("id", acct.id);
    }

    return new Response(JSON.stringify({ ok: true, processed: (accounts ?? []).length, results }), { status: 200 });
  } catch (e) {
    console.error(e);
    return new Response("error: " + (e as Error).message, { status: 500 });
  }
});