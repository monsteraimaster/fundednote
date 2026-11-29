import { esc, inr, num } from "../util.js";
import { page, input, area, download, formData, date } from "../ui.js";
import * as calc from "../calc.js";
import { activePlan, mockCheckout } from "../plans.js";

const n2 = (v) => Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const CALCS = [
  { id: "emi", name: "Loan EMI", fields: [["principal", "Loan amount (₹)"], ["annualRatePct", "Interest rate (% per year)"], ["months", "Tenure (months)"]], run: calc.emi, out: (r) => [["Monthly EMI", inr(r.emi)], ["Total interest", inr(r.totalInterest)], ["Total repayment", inr(r.totalPayment)]] },
  { id: "breakEven", name: "Break-even", fields: [["fixedCosts", "Fixed costs per month (₹)"], ["pricePerUnit", "Price per unit (₹)"], ["variableCostPerUnit", "Variable cost per unit (₹)"]], run: calc.breakEven, out: (r) => r.reachable ? [["Units to break even", n2(r.units)], ["Revenue to break even", inr(r.revenue)], ["Contribution per unit", inr(r.contributionMargin)]] : [["Result", "Price does not cover variable cost — no break-even"]] },
  { id: "runway", name: "Cash runway", fields: [["cash", "Cash in bank (₹)"], ["monthlyRevenue", "Monthly revenue (₹)"], ["monthlyExpenses", "Monthly expenses (₹)"]], run: calc.runway, out: (r) => r.profitable ? [["Result", "Revenue covers expenses — no cash burn"]] : [["Net burn per month", inr(r.netBurn)], ["Runway", n2(r.months) + " months"]] },
  { id: "unitEconomics", name: "Unit economics", fields: [["cac", "Cost to acquire a customer (₹)"], ["avgMonthlyRevenuePerCustomer", "Monthly revenue per customer (₹)"], ["grossMarginPct", "Gross margin (%)"], ["monthlyChurnPct", "Monthly churn (%)"]], run: calc.unitEconomics, out: (r) => [["Lifetime value", inr(r.ltv)], ["LTV : CAC", n2(r.ltvToCac) + " : 1"], ["Payback", n2(r.paybackMonths) + " months"], ["Average lifetime", n2(r.avgLifetimeMonths) + " months"]] },
  { id: "pricing", name: "Pricing from margin", fields: [["cost", "Cost per unit (₹)"], ["marginPct", "Target margin (% of price)"]], run: calc.pricing, out: (r) => [["Selling price", inr(r.price)], ["Profit per unit", inr(r.profit)], ["Markup on cost", n2(r.markupPct) + "%"]] },
];
export function calculators() {
  return { html: page("Calculators", "Estimates only. Calculated in your browser; nothing is saved.", "", `<div class="grid g2">${CALCS.map((c) => `<form class="card" data-calc="${c.id}"><h2>${esc(c.name)}</h2>${c.fields.map(([k, l]) => input(c.id + "-" + k, l, "", { type: "number", attrs: `data-k="${k}"` })).join("")}<div class="card flat" data-out style="background:var(--n-50)"><span class="muted small">Enter values to see the result.</span></div></form>`).join("")}</div>`),
  input(e) { const form = e.target.closest("[data-calc]"); if (!form) return; const c = CALCS.find((x) => x.id === form.dataset.calc), a = {}; let filled = true;
    form.querySelectorAll("[data-k]").forEach((i) => { if (i.value === "") filled = false; a[i.dataset.k] = Number(i.value); });
    const r = filled ? c.run(a) : null;
    form.querySelector("[data-out]").innerHTML = !filled ? `<span class="muted small">Enter values to see the result.</span>` : !r ? `<span class="small" style="color:var(--red-700)">These values cannot be calculated. Check the inputs.</span>` : c.out(r).map(([l, v]) => `<div class="row between"><span class="muted">${esc(l)}</span><b>${esc(v)}</b></div>`).join(""); } };
}

export function billing({ S, store, toast, reload }) {
  const cur = activePlan(S.plans, S.sub), plans = S.plans.filter((p) => p.is_active !== false).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  return { html: page("Plan", `You are on the ${cur.name} plan.`, "", `<div class="notice"><b>Free public beta · test mode.</b> Real payments are not enabled. Switching plans here charges nothing and no card or UPI details are requested.</div>
    <div class="grid g3">${plans.map((p) => `<div class="card"><div class="row between"><h2 style="margin:0">${esc(p.name)}</h2>${p.id === cur.id ? '<span class="badge ok">Current</span>' : ""}</div><div class="price">${p.price_inr ? inr(p.price_inr) : "Free"}<small class="muted"> / ${esc(p.period)}</small></div>
      <ul class="tight muted"><li>${p.limits.documents} saved documents</li><li>${p.limits.saved} saved opportunities</li><li>PDF and Word export</li><li>${p.limits.deck ? "Pitch deck drafts" : "No pitch deck drafts"}</li></ul>
      ${p.id === cur.id ? "" : `<button class="btn ${p.price_inr > cur.price_inr ? "primary" : ""} mt" data-act="switch" data-id="${esc(p.id)}">Switch (test mode)</button>`}</div>`).join("")}</div>`),
  on: { async switch(el) { const p = S.plans.find((x) => x.id === el.dataset.id); await store.upsert("v2_subscriptions", mockCheckout(S.user.id, p)); toast(`Switched to ${p.name} (test mode, nothing charged)`); await reload(); } } };
}

export function privacy({ S, store, toast, reload }) {
  const pr = S.privacy || {};
  return { html: page("Privacy", "Control your data.", "", `<div class="grid g2">
    <form class="card" data-form="prefs"><h2>Preferences</h2>
      <label class="check"><input type="checkbox" name="product_emails" ${pr.product_emails ? "checked" : ""}>Send me product updates by email</label>
      <label class="check"><input type="checkbox" name="usage_analytics" ${pr.usage_analytics ? "checked" : ""}>Allow anonymous usage analytics</label>
      <p class="hint">Both are off by default. FundedNote does not currently send marketing email or run analytics; this records your choice for when it does.</p><button class="btn primary" type="submit">Save preferences</button></form>
    <div class="card"><h2>Download your data</h2><p class="muted">A JSON file with your profile, documents, saved opportunities, plan and settings.</p><button class="btn" data-act="export">Download my data</button></div>
    <div class="card"><h2>Delete your workspace data</h2><p class="muted">Permanently deletes your business profile, documents, saved opportunities and preferences, and moves you to the Free plan. Records from the discontinued trading service are kept as financial records and are not affected.</p><button class="btn danger" data-act="wipe">Delete my workspace data</button></div>
    <div class="card"><h2>Policies</h2><p class="muted">These are drafts and have not been legally reviewed.</p><div class="row"><a class="btn sm" href="/privacy" target="_blank" rel="noopener">Privacy</a><a class="btn sm" href="/terms" target="_blank" rel="noopener">Terms</a><a class="btn sm" href="/refund" target="_blank" rel="noopener">Refunds</a></div></div></div>`),
  submit: { async prefs(form) { const fd = new FormData(form); await store.upsert("v2_privacy_settings", { user_id: S.user.id, product_emails: fd.has("product_emails"), usage_analytics: fd.has("usage_analytics") }); toast("Preferences saved"); await reload(); } },
  on: {
    async export() { const out = { exported_at: new Date().toISOString(), account: { email: S.user.email }, business_profile: S.profile, documents: S.docs, saved_opportunities: S.saved, subscription: S.sub, privacy_settings: S.privacy, legacy_claims: await store.list("v2_legacy_claims", { user_id: S.user.id }) };
      download(JSON.stringify(out, null, 2), "fundednote-my-data.json", "application/json"); await store.insert("v2_data_requests", { user_id: S.user.id, kind: "export", status: "open" }).catch(() => {}); },
    async wipe() { if (prompt('Type DELETE to permanently delete your workspace data.') !== "DELETE") return;
      for (const t of ["v2_documents", "v2_saved_opportunities", "v2_business_profiles", "v2_privacy_settings"]) await store.remove(t, { user_id: S.user.id });
      if (S.sub) await store.upsert("v2_subscriptions", { ...mockCheckout(S.user.id, { id: "free" }) });
      await store.insert("v2_data_requests", { user_id: S.user.id, kind: "delete_v2_data", status: "open" }).catch(() => {});
      toast("Workspace data deleted"); await reload(); },
  } };
}

const LEGACY = [
  ["accounts", "Challenge accounts", "created_at,level,phase,status,initial_balance,balance,expires_at", "created_at"],
  ["payments", "Payments", "created_at,level,amount,status,provider,upi_utr", "created_at"],
  ["payouts", "Payout requests", "requested_at,gross_profit,split_pct,payout_amount,status,utr,processed_at", "requested_at"],
];
const MONEY = /amount|balance|profit/;
export async function loadLegacy(db, uid) {
  const out = {};
  for (const [t, , cols, by] of LEGACY) { try { const { data, error } = await db.from(t).select(cols).eq("user_id", uid).order(by, { ascending: false }).limit(200); out[t] = error ? null : data; } catch { out[t] = null; } }
  return out;
}
export function legacy({ S, store, toast, reload }) {
  const L = S.legacy, claims = S.claims || [];
  const tbl = (rows) => { const cols = Object.keys(rows[0]).filter((c) => rows.some((r) => r[c] != null)); return `<div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th>${esc(c.replace(/_/g, " "))}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(/_at$/.test(c) ? date(r[c]) : typeof r[c] === "number" && MONEY.test(c) ? inr(r[c]) : r[c] ?? "—")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`; };
  return { html: page("Past account records", "History from the discontinued trading service.", "", `
    <div class="notice info">Trading challenges, deposits and the terminal are closed. Your past records are kept and shown here read-only. If you believe a payout or refund is outstanding, submit a claim below.</div>
    ${L ? LEGACY.map(([t, name]) => `<div class="card mb"><h2>${name}</h2>${L[t] == null ? `<p class="muted">These records could not be loaded. Email support@fundednote.in for a copy.</p>` : L[t].length ? tbl(L[t]) : `<p class="muted" style="margin:0">No records on this account.</p>`}</div>`).join("") : `<div class="notice">Past records are stored in the production database and are not loaded in this staging build.</div>`}
    <div class="grid g2"><form class="card" data-form="claim"><h2>Submit a claim</h2>${input("account_ref", "Account or payment reference (optional)", "", { max: 80 })}${input("amount_claimed", "Amount you believe is owed (₹)", "", { type: "number" })}${area("details", "Details", "", { ph: "What is outstanding, and when did you purchase or request it?", max: 2000 })}<p class="hint">A claim is a request for review. It is checked against our records and is not an acknowledgement that any amount is owed.</p><button class="btn primary" type="submit">Submit claim</button></form>
    <div class="card"><h2>Your claims</h2>${claims.length ? claims.map((c) => `<div style="padding:.5rem 0;border-bottom:1px solid var(--n-100)"><div class="row between"><b>${c.amount_claimed != null ? inr(c.amount_claimed) : "No amount given"}</b><span class="badge ${c.status === "settled" ? "ok" : c.status === "rejected" ? "bad" : "warn"}">${esc(c.status.replace("_", " "))}</span></div><div class="small muted">${date(c.created_at)} · ${esc(c.details)}</div>${c.admin_note ? `<div class="small"><b>Reply:</b> ${esc(c.admin_note)}</div>` : ""}</div>`).join("") : `<p class="muted" style="margin:0">No claims submitted.</p>`}</div></div>`),
  submit: { async claim(form) { const d = formData(form); if (d.details.length < 10) return toast("Please describe your claim (at least 10 characters).", true);
    await store.insert("v2_legacy_claims", { user_id: S.user.id, account_ref: d.account_ref || null, amount_claimed: d.amount_claimed === "" ? null : Math.max(0, num(d.amount_claimed)), details: d.details, status: "open" }); toast("Claim submitted"); await reload(); } } };
}
