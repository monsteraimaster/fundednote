// ============================================================
// FUNDED NOTE — cron-watchdog
// Har 15 min (pg_cron) — sirf check + email alert, paisa kabhi move nahi karta.
//   1. Razorpay pe paid lekin account nahi bana → fulfillPaidOrder se auto-recover (idempotent)
//   2. Market hours mein live prices purane → cron-monitor / Dhan feed ruka hai
//   3. Dhan token renew nahi hua / expire hone wala hai
//   4. Failed / passed account pe positions abhi bhi open
//   5. Manual UPI payments awaiting review, pending payouts, limit-exceeded refunds, open hedge flags (owner action)
// body {"mode":"digest"} → roz ka summary email (pg_cron 8 PM IST)
// Alert dedupe: alert_state table — same issue ka email max har ALERT_REPEAT_HOURS mein ek baar.
// Deploy: --no-verify-jwt · x-cron-secret required
// Secrets: CRON_SECRET, RESEND_API_KEY, ALERT_EMAIL (else ADMIN_EMAILS), (optional) ALERT_FROM / EMAIL_FROM, ALERT_REPEAT_HOURS
// ============================================================

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { fetchRazorpay, fulfillPaidOrder } from "../_shared/fulfill-payment.ts";

type Issue = { key: string; severity: "critical" | "action" | "info"; title: string; detail: string };

const IST_OFFSET_MS = 5.5 * 3600000;

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET")) {
    return new Response("unauthorized", { status: 401 });
  }
  const body = await req.json().catch(() => ({})) as { mode?: string };
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  try {
    const recovered: string[] = [];
    const issues = await collectIssues(admin, recovered);

    if (body.mode === "digest") {
      const html = await digestHtml(admin, issues, recovered);
      const sent = await sendEmail(`Funded Note — daily summary (${istDate()})`, html);
      return json({ ok: true, mode: "digest", issues: issues.length, sent });
    }

    const toSend = await dedupe(admin, issues);
    let sent = false;
    if (toSend.length || recovered.length) {
      const critical = toSend.some((i) => i.severity === "critical");
      sent = await sendEmail(
        `${critical ? "🚨" : "⚠️"} Funded Note: ${toSend.length} alert(s)${recovered.length ? `, ${recovered.length} auto-fixed` : ""}`,
        issuesHtml(toSend, recovered),
      );
      if (sent) await markSent(admin, toSend);
    }
    return json({ ok: true, issues: issues.length, emailed: toSend.length, recovered, sent });
  } catch (e) {
    console.error("cron-watchdog error:", e);
    const msg = e instanceof Error ? e.message : String(e);
    await sendEmail("🚨 Funded Note: watchdog crashed", `<p>cron-watchdog error:</p><pre>${esc(msg)}</pre>`);
    return json({ ok: false, error: msg }, 500);
  }
});

async function collectIssues(admin: SupabaseClient, recovered: string[]): Promise<Issue[]> {
  const issues: Issue[] = [];
  const now = Date.now();

  // ---- 1. Paid on Razorpay but no account (webhook + verify both missed) ----
  const { data: pending } = await admin.from("payments")
    .select("id, razorpay_order_id, created_at, amount, level")
    .eq("status", "created").not("razorpay_order_id", "is", null)
    .or("provider.is.null,provider.eq.razorpay")
    .lt("created_at", new Date(now - 20 * 60000).toISOString())
    .gt("created_at", new Date(now - 24 * 3600000).toISOString())
    .order("created_at", { ascending: true }).limit(300);
  type PendingRow = NonNullable<typeof pending>[number];
  // Razorpay lookups run in parallel; fulfilment stays sequential so per-buyer active-challenge limits are counted correctly.
  const findCaptured = async (p: PendingRow): Promise<string | null> => {
    try {
      const order = await fetchRazorpay(`/orders/${encodeURIComponent(p.razorpay_order_id)}`);
      if (!order || order.status !== "paid") return null;
      const pays = await fetchRazorpay(`/orders/${encodeURIComponent(p.razorpay_order_id)}/payments`);
      const items = (pays?.items ?? []) as Array<{ id: string; status: string }>;
      return items.find((x) => x.status === "captured")?.id ?? null;
    } catch (e) {
      console.warn("payment check failed", p.razorpay_order_id, e);
      return null;
    }
  };
  const recover = async (p: PendingRow, paymentId: string) => {
    try {
      const r = await fulfillPaidOrder({
        orderId: p.razorpay_order_id, paymentId, email: "", name: "", phone: "", level: 0,
      });
      if (r.ok && (r.status === "paid" || r.status === "limit")) {
        recovered.push(`Order ${p.razorpay_order_id} (₹${p.amount}, L${p.level}) → ${r.status}`);
      } else if (!(r.ok && r.status === "processing")) {
        issues.push({
          key: `payment_stuck:${p.id}`, severity: "critical",
          title: "Payment received but account not created",
          detail: `Order ${p.razorpay_order_id} (₹${p.amount}, Level ${p.level}) — auto-recover result: ${r.status}${"message" in r ? ` (${r.message})` : ""}`,
        });
      }
    } catch (e) {
      console.warn("payment recovery failed", p.razorpay_order_id, e);
    }
  };
  const rows = pending ?? [];
  if (rows.length >= 300) {
    issues.push({
      key: "payment_scan_capped", severity: "action",
      title: "Too many unpaid orders to scan",
      detail: "300+ unpaid orders in the last 24h; newer ones were not checked for missed payments this run. Check Razorpay dashboard for paid orders without accounts.",
    });
  }
  for (let i = 0; i < rows.length; i += 10) {
    const batch = rows.slice(i, i + 10);
    const ids = await Promise.all(batch.map(findCaptured));
    for (let j = 0; j < batch.length; j++) if (ids[j]) await recover(batch[j], ids[j]!);
  }

  // ---- 2. Market data / cron-monitor stale (Mon–Fri 9:20–15:25 IST) ----
  // cron-monitor runs until 15:35 (square-off from 15:20), so the heartbeat check covers the 15:30 watchdog run too.
  if (isMarketHours(now, 15 * 60 + 35)) {
    const { data: hb } = await admin.from("app_config")
      .select("updated_at").eq("key", "cron_monitor_heartbeat").maybeSingle();
    const hbMin = hb?.updated_at ? (now - new Date(hb.updated_at).getTime()) / 60000 : Infinity;
    if (hbMin > 5) {
      issues.push({
        key: "cron_monitor_stopped", severity: "critical",
        title: "cron-monitor is not running",
        detail: `Last run ${Number.isFinite(hbMin) ? Math.round(hbMin) + " min ago" : "never"}. SL/target/breach/square-off checks are NOT running — check cron.job / cron.job_run_details.`,
      });
    }
  }
  if (isMarketHours(now)) {
    const { data: lp } = await admin.from("live_prices")
      .select("updated_at").order("updated_at", { ascending: false }).limit(1).maybeSingle();
    const ageMin = lp?.updated_at ? (now - new Date(lp.updated_at).getTime()) / 60000 : Infinity;
    if (ageMin > 5) {
      issues.push({
        key: "prices_stale", severity: "critical",
        title: "Live prices are not updating",
        detail: `Last price update ${Number.isFinite(ageMin) ? Math.round(ageMin) + " min ago" : "never"}. Dhan feed or get-chain is failing — positions are being checked against old prices.`,
      });
    }
  }

  // ---- 3. Dhan token ----
  const { data: tok } = await admin.from("app_config")
    .select("value, updated_at").eq("key", "dhan_access_token").maybeSingle();
  if (!tok?.value) {
    issues.push({ key: "dhan_token_missing", severity: "critical", title: "Dhan token missing", detail: "app_config.dhan_access_token is empty." });
  } else {
    const exp = jwtExp(String(tok.value));
    const hoursLeft = exp ? (exp * 1000 - now) / 3600000 : null;
    if (hoursLeft !== null && hoursLeft < 6) {
      issues.push({
        key: "dhan_token_expiring", severity: "critical",
        title: hoursLeft <= 0 ? "Dhan token EXPIRED" : "Dhan token expiring soon",
        detail: `${hoursLeft <= 0 ? "Expired" : `~${hoursLeft.toFixed(1)}h left`}. dhan-renew-token is failing — generate a new token at web.dhan.co and update app_config.`,
      });
    } else if (tok.updated_at && now - new Date(tok.updated_at).getTime() > 26 * 3600000) {
      issues.push({
        key: "dhan_renew_stale", severity: "action",
        title: "Dhan token not renewed in 26h",
        detail: "dhan-renew-token cron may not be running.",
      });
    }
  }

  // ---- 4. Open positions on closed accounts ----
  const { data: closedAccts } = await admin.from("accounts").select("id").in("status", ["failed", "passed"])
    .gt("created_at", new Date(now - 90 * 86400000).toISOString()).limit(1000);
  const closedIds = (closedAccts ?? []).map((a) => a.id);
  if (closedIds.length) {
    const { count } = await admin.from("positions").select("id", { count: "exact", head: true })
      .eq("is_open", true).in("account_id", closedIds);
    if (count) {
      issues.push({
        key: "orphan_positions", severity: "action",
        title: `${count} open position(s) on failed/passed accounts`,
        detail: "cron-monitor should sweep these when live quotes are available; check Admin if this persists.",
      });
    }
  }

  // ---- 5. Owner actions ----
  const { data: upi } = await admin.from("payments").select("id, amount, created_at")
    .eq("status", "awaiting_review").order("created_at", { ascending: true }).limit(200);
  if (upi?.length) {
    const total = upi.reduce((s, p) => s + Number(p.amount || 0), 0);
    const oldestH = (now - new Date(upi[0].created_at).getTime()) / 3600000;
    const sev = oldestH > 2 ? "critical" : "action";
    issues.push({
      key: `upi_review:${istDate()}:${sev}`, severity: sev,
      title: `${upi.length} UPI payment(s) waiting for approval`,
      detail: `Total ₹${total.toLocaleString("en-IN")}, oldest ${oldestH < 1 ? Math.round(oldestH * 60) + " min" : oldestH.toFixed(1) + "h"} ago. Match the UTR in your bank app, then approve/reject in Admin → Payments. Buyers get their account only after approval.`,
    });
  }
  const { data: payouts } = await admin.from("payouts").select("id, payout_amount, created_at").eq("status", "requested");
  if (payouts?.length) {
    const total = payouts.reduce((s, p) => s + Number(p.payout_amount || 0), 0);
    issues.push({
      key: `payouts_pending:${istDate()}`, severity: "action",
      title: `${payouts.length} payout request(s) pending`,
      detail: `Total ₹${total.toLocaleString("en-IN")}. Approve/reject in Admin → Payouts (UPI transfer + UTR is manual by design).`,
    });
  }
  const { data: refunds } = await admin.from("payments").select("id, amount, provider, razorpay_payment_id, upi_utr, buyer_email")
    .eq("status", "paid_limit_exceeded").limit(50);
  for (const r of refunds ?? []) {
    const how = r.provider === "manual_upi"
      ? `UPI UTR ${r.upi_utr || r.razorpay_payment_id || "?"} from ${r.buyer_email ?? "?"} — send the refund back by UPI from your bank app`
      : r.provider === "payu"
      ? `PayU payment ${r.razorpay_payment_id ?? "?"} — refund from the PayU dashboard`
      : `Razorpay payment ${r.razorpay_payment_id ?? "?"} — refund from the Razorpay dashboard`;
    issues.push({
      key: `refund_due:${r.id}`, severity: "action",
      title: "Refund due (buyer already had 3 active challenges)",
      detail: `₹${r.amount}, ${how}, then set this payments row's status to 'refunded' (stops this alert).`,
    });
  }
  const { count: flagCount } = await admin.from("flags").select("id", { count: "exact", head: true }).eq("status", "open");
  if (flagCount) {
    issues.push({
      key: `flags_open:${istDate()}`, severity: "info",
      title: `${flagCount} open risk flag(s)`,
      detail: "Review in Admin → Flags (hedging / identity mismatch).",
    });
  }

  return issues;
}

/** Returns issues that should be emailed now; clears resolved issues. Caller records sends via markSent. */
async function dedupe(admin: SupabaseClient, issues: Issue[]): Promise<Issue[]> {
  const repeatH = Number(Deno.env.get("ALERT_REPEAT_HOURS") ?? 6) || 6;
  const keys = issues.map((i) => i.key);
  const { data: rows } = await admin.from("alert_state").select("key, last_sent");
  const last = new Map((rows ?? []).map((r) => [r.key, new Date(r.last_sent).getTime()]));
  const stale = (rows ?? []).map((r) => r.key).filter((k) => !keys.includes(k));
  if (stale.length) await admin.from("alert_state").delete().in("key", stale);

  const now = Date.now();
  return issues.filter((i) => !last.has(i.key) || now - (last.get(i.key) ?? 0) > repeatH * 3600000);
}

async function markSent(admin: SupabaseClient, sent: Issue[]): Promise<void> {
  if (!sent.length) return;
  const at = new Date().toISOString();
  await admin.from("alert_state").upsert(sent.map((i) => ({ key: i.key, last_sent: at })), { onConflict: "key" });
}

async function digestHtml(admin: SupabaseClient, issues: Issue[], recovered: string[]): Promise<string> {
  const since = new Date(Date.now() - 24 * 3600000).toISOString();
  const [pay, affSignups, created, passed, failed, payReq, payPaid, active, funded] = await Promise.all([
    // Sales dated by account issue time, so UPI orders approved >24h after checkout still count
    admin.from("accounts").select("payment_id").eq("phase", "challenge").not("payment_id", "is", null).gt("created_at", since),
    // Paid affiliate signups: the affiliates row is created when the payment is approved
    admin.from("affiliates").select("signup_payment_id").not("signup_payment_id", "is", null).gt("created_at", since),
    admin.from("audit_log").select("id", { count: "exact", head: true }).eq("event", "account_created").gt("created_at", since),
    admin.from("audit_log").select("id", { count: "exact", head: true }).eq("event", "challenge_passed_funded_created").gt("created_at", since),
    admin.from("audit_log").select("id", { count: "exact", head: true }).in("event", ["account_failed", "account_expired"]).gt("created_at", since),
    admin.from("audit_log").select("id", { count: "exact", head: true }).eq("event", "payout_requested").gt("created_at", since),
    admin.from("audit_log").select("id", { count: "exact", head: true }).eq("event", "payout_paid").gt("created_at", since),
    admin.from("accounts").select("id", { count: "exact", head: true }).eq("status", "active"),
    admin.from("accounts").select("id", { count: "exact", head: true }).eq("status", "funded"),
  ]);
  const payIds = [
    ...(pay.data ?? []).map((a) => a.payment_id),
    ...(affSignups.data ?? []).map((a) => a.signup_payment_id),
  ];
  const { data: sold } = payIds.length
    ? await admin.from("payments").select("amount").in("id", payIds)
    : { data: [] as { amount: number }[] };
  const revenue = (sold ?? []).reduce((s, p) => s + Number(p.amount || 0), 0);
  const rows: [string, string | number][] = [
    ["Sales (24h)", `${payIds.length} · ₹${revenue.toLocaleString("en-IN")}`],
    ["Challenges created", created.count ?? 0],
    ["Passed → funded", passed.count ?? 0],
    ["Failed", failed.count ?? 0],
    ["Payouts requested / paid", `${payReq.count ?? 0} / ${payPaid.count ?? 0}`],
    ["Active challenges now", active.count ?? 0],
    ["Funded accounts now", funded.count ?? 0],
  ];
  return `<h2>Funded Note — last 24h</h2>
<table cellpadding="6" style="border-collapse:collapse">${
    rows.map(([k, v]) => `<tr><td style="border-bottom:1px solid #eee">${esc(k)}</td><td style="border-bottom:1px solid #eee"><b>${esc(String(v))}</b></td></tr>`).join("")
  }</table>
<h3>Open items</h3>${issues.length || recovered.length ? issuesHtml(issues, recovered) : "<p>✅ Nothing needs your attention.</p>"}`;
}

function issuesHtml(issues: Issue[], recovered: string[]): string {
  const icon = { critical: "🚨", action: "👉", info: "ℹ️" } as const;
  const order = { critical: 0, action: 1, info: 2 } as const;
  const list = [...issues].sort((a, b) => order[a.severity] - order[b.severity])
    .map((i) => `<li><b>${icon[i.severity]} ${esc(i.title)}</b><br>${esc(i.detail)}</li>`).join("");
  const rec = recovered.length
    ? `<p><b>✅ Auto-fixed:</b></p><ul>${recovered.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>`
    : "";
  const site = (Deno.env.get("SITE_URL") ?? "https://fundednote.in").replace(/\/$/, "");
  return `${list ? `<ul>${list}</ul>` : ""}${rec}<p><a href="${site}/admin">Open Admin</a></p>`;
}

async function sendEmail(subject: string, html: string): Promise<boolean> {
  const key = Deno.env.get("RESEND_API_KEY");
  const to = Deno.env.get("ALERT_EMAIL") || Deno.env.get("ADMIN_EMAILS");
  if (!key || !to) {
    console.warn("RESEND_API_KEY / ALERT_EMAIL / ADMIN_EMAILS not set — alert not emailed:", subject);
    return false;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: Deno.env.get("ALERT_FROM") || Deno.env.get("EMAIL_FROM") || "Funded Note Alerts <noreply@fundednote.in>",
      to: to.split(",").map((s) => s.trim()).filter(Boolean),
      subject,
      html,
    }),
  });
  if (!res.ok) console.error("Resend failed:", res.status, await res.text().catch(() => ""));
  return res.ok;
}

function isMarketHours(now: number, endMins = 15 * 60 + 25): boolean {
  const ist = new Date(now + IST_OFFSET_MS);
  const day = ist.getUTCDay();
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return day >= 1 && day <= 5 && mins >= 9 * 60 + 20 && mins <= endMins;
}

function jwtExp(token: string): number | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const payload = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload.exp === "number" ? payload.exp : null;
  } catch {
    return null;
  }
}

function istDate(): string {
  return new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
