// ============================================================
// FUNDED NOTE — Edge Function 9: admin-action
// Admin ops: payouts, flags, account freeze/fail, trader bundle
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type AdminClient = ReturnType<typeof createClient>;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const {
      action, payout_id, utr, note, flag_id, flag_status,
      account_id, user_id, reason,
    } = body || {};

    const jwt = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );
    const { data: { user }, error: userErr } = await admin.auth.getUser(jwt);
    if (userErr || !user) return json({ error: "Login required" }, 401);

    const { data: prof } = await admin.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
    const email = String(user.email || "").toLowerCase();
    const allow = (Deno.env.get("ADMIN_EMAILS") || "jaidcrack3@gmail.com,jaidulrk4rapper@gmail.com")
      .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const emailAdmin = allow.includes(email);
    if (!prof?.is_admin && !emailAdmin) return json({ error: "Admin access required" }, 403);
    if (emailAdmin && !prof?.is_admin) {
      await admin.from("profiles").update({ is_admin: true }).eq("id", user.id);
    }

    // ============ ACTION: get_desk_snapshot ============
    if (action === "get_desk_snapshot") {
      const [
        { data: accounts, error: aErr },
        { data: payments, error: payErr },
        { data: payouts, error: poErr },
        { data: flags, error: fErr },
        { data: openPos, error: posErr },
        { data: pxRows, error: pxErr },
      ] = await Promise.all([
        admin.from("accounts").select("id,level,phase,status,user_id,balance,equity,initial_balance,trading_days,result_reason,created_at,expires_at,day_start_equity").order("created_at", { ascending: false }).limit(400),
        admin.from("payments").select("id,amount,status,created_at,user_id,level").order("created_at", { ascending: false }).limit(80),
        admin.from("payouts").select("*").order("requested_at", { ascending: false }).limit(80),
        admin.from("flags").select("*").eq("status", "open").order("created_at", { ascending: false }).limit(50),
        admin.from("positions").select("id,account_id,is_open,opened_at").eq("is_open", true).limit(500),
        admin.from("live_prices").select("updated_at").order("updated_at", { ascending: false }).limit(1),
      ]);
      const err = aErr || payErr || poErr || fErr || posErr || pxErr;
      if (err) return json({ error: err.message }, 500);

      const uids = [...new Set([
        ...(accounts || []).map((a: { user_id: string }) => a.user_id),
        ...(payouts || []).map((p: { user_id: string }) => p.user_id),
        ...(flags || []).map((f: { user_id: string }) => f.user_id),
        ...(payments || []).map((p: { user_id: string }) => p.user_id),
      ].filter(Boolean))];

      const names: Record<string, unknown> = {};
      for (let i = 0; i < uids.length; i += 150) {
        const chunk = uids.slice(i, i + 150);
        const { data: profs } = await admin.from("profiles").select("id, full_name, phone, upi_id, pan, payout_locked").in("id", chunk);
        (profs || []).forEach((p: { id: string }) => { names[p.id] = p; });
      }

      return json({
        ok: true,
        accounts: accounts || [],
        payments: payments || [],
        payouts: payouts || [],
        flags: flags || [],
        openPos: openPos || [],
        lastPx: pxRows?.[0]?.updated_at || null,
        names,
      });
    }

    // ============ ACTION: approve_payout ============
    if (action === "approve_payout") {
      if (!payout_id) return json({ error: "payout_id required" }, 400);
      if (!utr || !String(utr).trim()) {
        return json({ error: "UTR / transaction reference required after UPI transfer" }, 400);
      }

      const { data: p, error: pErr } = await admin.from("payouts").select("*").eq("id", payout_id).maybeSingle();
      if (pErr) return json({ error: pErr.message }, 500);
      if (!p) return json({ error: "Payout not found" }, 404);
      if (p.status !== "requested") return json({ error: `Already ${p.status}` }, 400);

      const { data: acct, error: aErr } = await admin.from("accounts").select("id, initial_balance").eq("id", p.account_id).maybeSingle();
      if (aErr) return json({ error: aErr.message }, 500);
      if (!acct) return json({ error: "Account missing for this payout" }, 409);

      const initial = Number(acct.initial_balance);
      if (!Number.isFinite(initial)) return json({ error: "Account initial_balance invalid" }, 409);

      const { data: updated, error: uErr } = await admin.from("payouts").update({
        status: "paid",
        utr: String(utr).trim(),
        admin_note: note ?? null,
        processed_at: new Date().toISOString(),
      }).eq("id", payout_id).eq("status", "requested").select("id");
      if (uErr) return json({ error: uErr.message }, 500);
      if (!updated?.length) return json({ error: "Payout already processed" }, 409);

      const { error: resetErr } = await admin.from("accounts").update({
        balance: initial,
        equity: initial,
        day_start_equity: initial,
        best_day_profit: 0,
      }).eq("id", p.account_id);
      if (resetErr) {
        return json({ error: "Paid but account reset failed: " + resetErr.message, paid: true }, 500);
      }

      await admin.from("audit_log").insert({
        account_id: p.account_id,
        event: "payout_paid",
        detail: { payout_id, amount: p.payout_amount, utr: String(utr).trim(), by: user.id },
      });
      return json({ ok: true, message: "Payout marked paid + account reset" });
    }

    // ============ ACTION: reject_payout ============
    if (action === "reject_payout") {
      if (!payout_id) return json({ error: "payout_id required" }, 400);
      const { data: updated, error } = await admin.from("payouts").update({
        status: "rejected",
        admin_note: note ?? "Rejected",
        processed_at: new Date().toISOString(),
      }).eq("id", payout_id).eq("status", "requested").select("id, account_id");
      if (error) return json({ error: error.message }, 500);
      if (!updated?.length) return json({ error: "Invalid payout (already processed?)" }, 400);

      await admin.from("audit_log").insert({
        account_id: updated[0].account_id,
        event: "payout_rejected",
        detail: { payout_id, note, by: user.id },
      });
      return json({ ok: true, message: "Payout rejected" });
    }

    // ============ ACTION: scan_hedges ============
    if (action === "scan_hedges") {
      const { data: suspects, error } = await admin.from("v_hedge_suspects").select("*").limit(50);
      if (error) return json({ error: "Hedge view error: " + error.message }, 500);
      let created = 0;
      for (const s of suspects ?? []) {
        const { data: existing } = await admin.from("flags")
          .select("id").eq("type", "hedge")
          .contains("evidence", { order_1: s.order_1, order_2: s.order_2 }).maybeSingle();
        if (existing) continue;
        const { error: insErr } = await admin.from("flags").insert({
          user_id: s.user_id,
          account_id: s.acc_1,
          type: "hedge",
          status: "open",
          evidence: s,
        });
        if (!insErr) created++;
      }
      return json({ ok: true, suspects: suspects?.length ?? 0, new_flags: created });
    }

    // ============ ACTION: resolve_flag ============
    if (action === "resolve_flag") {
      if (!flag_id) return json({ error: "flag_id required" }, 400);
      if (!["cleared", "confirmed"].includes(flag_status)) {
        return json({ error: "flag_status must be cleared or confirmed" }, 400);
      }

      const { data: f, error: fErr } = await admin.from("flags").select("*").eq("id", flag_id).maybeSingle();
      if (fErr) return json({ error: fErr.message }, 500);
      if (!f) return json({ error: "Flag not found" }, 404);
      if (f.status !== "open") return json({ error: `Flag already ${f.status}` }, 400);

      if (flag_status === "confirmed") {
        const ev = f.evidence ?? {};
        const accIds = [ev.acc_1, ev.acc_2, f.account_id].filter(Boolean);
        const unique = [...new Set(accIds.map(String))];
        if (!unique.length) return json({ error: "No account ids in flag evidence" }, 400);
        for (const accId of unique) {
          await admin.from("accounts").update({
            status: "frozen",
            result_reason: "Cross-account hedging confirmed — rulebook violation",
          }).eq("id", accId);
          await admin.from("audit_log").insert({
            account_id: accId,
            event: "account_frozen",
            detail: { flag_id, by: user.id },
          });
        }
      }

      const { data: updated, error: upErr } = await admin.from("flags").update({
        status: flag_status,
        resolved_at: new Date().toISOString(),
      }).eq("id", flag_id).eq("status", "open").select("id");
      if (upErr) return json({ error: upErr.message }, 500);
      if (!updated?.length) return json({ error: "Flag already resolved" }, 409);
      return json({ ok: true });
    }

    // ============ ACTION: freeze_account ============
    if (action === "freeze_account") {
      if (!account_id) return json({ error: "account_id required" }, 400);
      const { data: acct } = await admin.from("accounts").select("id, status").eq("id", account_id).maybeSingle();
      if (!acct) return json({ error: "Account not found" }, 404);
      const why = String(reason || "Frozen by admin").slice(0, 240);
      const { error } = await admin.from("accounts").update({
        status: "frozen",
        result_reason: why,
      }).eq("id", account_id);
      if (error) return json({ error: error.message }, 500);
      await admin.from("audit_log").insert({
        account_id,
        event: "account_frozen",
        detail: { reason: why, by: user.id, prev_status: acct.status },
      });
      return json({ ok: true, message: "Account frozen" });
    }

    // ============ ACTION: unfreeze_account ============
    if (action === "unfreeze_account") {
      if (!account_id) return json({ error: "account_id required" }, 400);
      const { data: acct } = await admin.from("accounts").select("id, status, phase").eq("id", account_id).maybeSingle();
      if (!acct) return json({ error: "Account not found" }, 404);
      if (String(acct.status).toLowerCase() !== "frozen") {
        return json({ error: `Account is ${acct.status}, not frozen` }, 400);
      }
      const phase = String(acct.phase || "").toLowerCase();
      const next = phase === "funded" ? "funded" : "active";
      const { error } = await admin.from("accounts").update({
        status: next,
        result_reason: null,
      }).eq("id", account_id);
      if (error) return json({ error: error.message }, 500);
      await admin.from("audit_log").insert({
        account_id,
        event: "account_unfrozen",
        detail: { by: user.id, new_status: next },
      });
      return json({ ok: true, message: `Account unfrozen → ${next}` });
    }

    // ============ ACTION: fail_account ============
    if (action === "fail_account") {
      if (!account_id) return json({ error: "account_id required" }, 400);
      const { data: acct } = await admin.from("accounts").select("*").eq("id", account_id).maybeSingle();
      if (!acct) return json({ error: "Account not found" }, 404);

      const why = String(reason || "Failed by admin").slice(0, 240);
      const closed = await flattenOpenPositions(admin, acct);
      const { error } = await admin.from("accounts").update({
        status: "failed",
        result_reason: why,
      }).eq("id", account_id);
      if (error) return json({ error: error.message }, 500);

      await admin.from("audit_log").insert({
        account_id,
        event: "account_failed",
        detail: { reason: why, by: user.id, positions_closed: closed },
      });
      return json({ ok: true, message: `Account failed · ${closed} position(s) closed` });
    }

    // ============ ACTION: get_trader ============
    if (action === "get_trader") {
      if (!user_id) return json({ error: "user_id required" }, 400);
      const { data: profile } = await admin.from("profiles")
        .select("id, full_name, phone, upi_id, pan, payout_locked, is_admin, created_at")
        .eq("id", user_id).maybeSingle();
      if (!profile) return json({ error: "Trader not found" }, 404);

      const { data: accounts } = await admin.from("accounts")
        .select("*").eq("user_id", user_id).order("created_at", { ascending: false }).limit(40);
      const ids = (accounts || []).map((a: { id: string }) => a.id);

      let positions: unknown[] = [];
      let audit: unknown[] = [];
      if (ids.length) {
        const [posR, audR] = await Promise.all([
          admin.from("positions")
            .select("id, account_id, instrument_id, lots, avg_entry, is_open, realized_pnl, opened_at, closed_at, exit_reason")
            .in("account_id", ids).order("opened_at", { ascending: false }).limit(40),
          admin.from("audit_log").select("*").in("account_id", ids).order("created_at", { ascending: false }).limit(30),
        ]);
        positions = posR.data || [];
        audit = audR.data || [];
      }

      const [{ data: payouts }, { data: payments }] = await Promise.all([
        admin.from("payouts").select("*").eq("user_id", user_id).order("requested_at", { ascending: false }).limit(20),
        admin.from("payments").select("*").eq("user_id", user_id).order("created_at", { ascending: false }).limit(20),
      ]);

      let authEmail: string | null = null;
      try {
        const { data: u } = await admin.auth.admin.getUserById(user_id);
        authEmail = u?.user?.email ?? null;
      } catch (_) {}

      return json({
        ok: true,
        trader: { ...profile, email: authEmail },
        accounts: accounts || [],
        positions,
        payouts: payouts || [],
        payments: payments || [],
        audit,
      });
    }

    // ============ CMS: challenges + feature flags ============
    if (action === "cms_list") {
      const [{ data: levels, error: lErr }, { data: features, error: fErr }] = await Promise.all([
        admin.from("level_config").select("*").order("sort_order", { ascending: true }).order("level", { ascending: true }),
        admin.from("app_features").select("*").order("key"),
      ]);
      if (lErr) return json({ error: "level_config: " + lErr.message + " — run CMS SQL migration" }, 500);
      if (fErr) return json({ error: "app_features: " + fErr.message + " — run CMS SQL migration" }, 500);
      return json({ ok: true, levels: levels || [], features: features || [] });
    }

    if (action === "cms_upsert_level") {
      const row = body?.level || body?.row;
      if (!row || row.level == null) return json({ error: "level object with level number required" }, 400);
      const levelNum = Number(row.level);
      if (!Number.isInteger(levelNum) || levelNum < 1 || levelNum > 99) {
        return json({ error: "level must be integer 1–99" }, 400);
      }
      const fee = Number(row.fee);
      const account_size = Number(row.account_size);
      if (!(fee > 0) || !(account_size > 0)) return json({ error: "fee and account_size must be > 0" }, 400);
      // reset_fee is NOT NULL with no DB default — upsert must always send it
      const reset_fee = row.reset_fee != null && row.reset_fee !== ""
        ? Number(row.reset_fee)
        : Math.round(fee / 2);
      if (!(reset_fee >= 0)) return json({ error: "reset_fee must be ≥ 0" }, 400);

      const payload = {
        level: levelNum,
        fee,
        account_size,
        reset_fee,
        lot_size: Number(row.lot_size ?? 65),
        max_lots: Number(row.max_lots ?? 2),
        profit_target_pct: Number(row.profit_target_pct ?? 8),
        daily_loss_pct: Number(row.daily_loss_pct ?? 4),
        max_drawdown_pct: Number(row.max_drawdown_pct ?? 8),
        min_trading_days: Number(row.min_trading_days ?? 5),
        consistency_max_day_pct: Number(row.consistency_max_day_pct ?? 40),
        max_open_premium_pct: Number(row.max_open_premium_pct ?? 50),
        max_risk_per_trade_pct: Number(row.max_risk_per_trade_pct ?? 2),
        profit_split_pct: Number(row.profit_split_pct ?? 70),
        challenge_days: Number(row.challenge_days ?? 5),
        is_active: row.is_active !== false,
        title: String(row.title || `Level ${levelNum}`).slice(0, 80),
        blurb: row.blurb != null ? String(row.blurb).slice(0, 280) : null,
        sort_order: Number(row.sort_order ?? levelNum),
      };

      const { data, error } = await admin.from("level_config").upsert(payload, { onConflict: "level" }).select("*").single();
      if (error) return json({ error: error.message }, 500);

      await softAudit(admin, "cms_level_upsert", { level: levelNum, by: user.id, payload });

      return json({ ok: true, level: data, message: `Level ${levelNum} saved` });
    }

    if (action === "cms_set_level_active") {
      const levelNum = Number(body?.level);
      if (!Number.isInteger(levelNum)) return json({ error: "level required" }, 400);
      const is_active = body?.is_active !== false && body?.is_active !== "false";
      const { data, error } = await admin.from("level_config")
        .update({ is_active })
        .eq("level", levelNum)
        .select("*")
        .maybeSingle();
      if (error) return json({ error: error.message }, 500);
      if (!data) return json({ error: "Level not found" }, 404);

      await softAudit(admin, is_active ? "cms_level_enabled" : "cms_level_disabled", {
        level: levelNum,
        by: user.id,
      });

      return json({
        ok: true,
        level: data,
        message: is_active ? `Level ${levelNum} live on landing` : `Level ${levelNum} removed from landing/buy`,
      });
    }

    if (action === "cms_upsert_feature") {
      const key = String(body?.key || "").trim();
      if (!/^[a-z][a-z0-9_]{1,62}$/.test(key)) {
        return json({ error: "key: lowercase snake_case, 2–63 chars" }, 400);
      }
      const label = String(body?.label || key).slice(0, 120);
      const description = body?.description != null ? String(body.description).slice(0, 400) : null;
      const enabled = body?.enabled !== false && body?.enabled !== "false";
      const meta = body?.meta && typeof body.meta === "object" ? body.meta : {};

      const { data, error } = await admin.from("app_features").upsert({
        key, label, description, enabled, meta, updated_at: new Date().toISOString(),
      }, { onConflict: "key" }).select("*").single();
      if (error) return json({ error: error.message }, 500);

      await softAudit(admin, "cms_feature_upsert", { key, enabled, by: user.id });

      return json({ ok: true, feature: data, message: `Feature ${key} saved` });
    }

    if (action === "cms_toggle_feature") {
      const key = String(body?.key || "").trim();
      if (!key) return json({ error: "key required" }, 400);
      const { data: cur, error: rErr } = await admin.from("app_features").select("*").eq("key", key).maybeSingle();
      if (rErr) return json({ error: rErr.message }, 500);
      if (!cur) return json({ error: "Feature not found" }, 404);
      const enabled = body?.enabled != null
        ? (body.enabled !== false && body.enabled !== "false")
        : !cur.enabled;
      const { data, error } = await admin.from("app_features")
        .update({ enabled, updated_at: new Date().toISOString() })
        .eq("key", key)
        .select("*")
        .single();
      if (error) return json({ error: error.message }, 500);

      await softAudit(admin, "cms_feature_toggle", { key, enabled, by: user.id });

      return json({ ok: true, feature: data, message: `${key} → ${enabled ? "ON" : "OFF"}` });
    }

    if (action === "cms_delete_feature") {
      const key = String(body?.key || "").trim();
      if (!key) return json({ error: "key required" }, 400);
      const { error } = await admin.from("app_features").delete().eq("key", key);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, message: `Feature ${key} deleted` });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "Server error: " + (e?.message || String(e)) }, 500);
  }
});

/** Best-effort audit for CMS (no account_id; ignore failures) */
async function softAudit(admin: AdminClient, event: string, detail: Record<string, unknown>) {
  try {
    const { error } = await admin.from("audit_log").insert({ event, detail });
    if (error) console.warn("softAudit", event, error.message);
  } catch (e) {
    console.warn("softAudit throw", event, e);
  }
}

/** Close open positions at live LTP (or mark flat at entry if no price). Updates account balance. */
async function flattenOpenPositions(admin: AdminClient, acct: Record<string, unknown>) {
  const accountId = String(acct.id);
  const { data: opens } = await admin.from("positions")
    .select("*").eq("account_id", accountId).eq("is_open", true);
  if (!opens?.length) return 0;

  const { data: cfg } = await admin.from("level_config").select("lot_size").eq("level", acct.level).maybeSingle();
  const LOT_SIZE = Number(cfg?.lot_size || 65);
  let balance = Number(acct.balance || 0);
  let closed = 0;

  for (const pos of opens) {
    const { data: px } = await admin.from("live_prices").select("ltp").eq("instrument_id", pos.instrument_id).maybeSingle();
    const exitPrice = px?.ltp != null ? Number(px.ltp) : Number(pos.avg_entry);
    const pnl = Math.round((exitPrice - Number(pos.avg_entry)) * Number(pos.lots) * LOT_SIZE * 100) / 100;
    balance = Math.round((balance + pnl) * 100) / 100;

    await admin.from("positions").update({
      is_open: false,
      exit_price: exitPrice,
      realized_pnl: pnl,
      exit_reason: "admin_fail",
      closed_at: new Date().toISOString(),
    }).eq("id", pos.id);
    closed++;
  }

  await admin.from("accounts").update({ balance, equity: balance }).eq("id", accountId);
  return closed;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
