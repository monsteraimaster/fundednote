import { esc, inr, safeUrl, slugify, num } from "../util.js";
import { page, input, area, select, checks, verifyBadge, formData, date } from "../ui.js";
import { STAGES, SECTORS, FOUNDER_TAGS, TYPES } from "../data/options.js";
import { SEED_OPPORTUNITIES } from "../data/opportunities.js";
import { validatePlan } from "../plans.js";
const TABS = [["overview", "Overview"], ["opportunities", "Opportunities"], ["plans", "Plans"], ["claims", "Legacy claims"], ["payments", "Legacy payments"], ["lookup", "Customer lookup"], ["audit", "Audit log"], ["requests", "Data requests"], ["errors", "Errors"]];

export async function loadAdmin(store) {
  const [claims, requests, errors, subs] = await Promise.all(["v2_legacy_claims", "v2_data_requests", "v2_error_log", "v2_subscriptions"].map((t) => store.list(t).catch(() => [])));
  const allOpps = await store.list("v2_opportunities"), allPlans = await store.list("v2_plans");
  const local = store.mode === "local";
  const [unlinked, recon, access, profileAudit] = local ? [[], [], [], []] : await Promise.all([store.rpc("v2_admin_unlinked_payments"), store.list("v2_payment_reconciliation"), store.list("v2_admin_access_log"), store.list("v2_profile_audit")].map((p) => p.catch(() => [])));
  return { claims, requests, errors, subs, allOpps, allPlans, unlinked: unlinked || [], recon, access, profileAudit, lookup: null };
}
export function admin(ctx, tab = "overview", arg) {
  const { S, store, toast, reload, go } = ctx, A = S.admin;
  if (!S.user.is_admin || !A) return { html: page("Admin", "", "", `<div class="notice bad">You do not have admin access.</div>`) };
  const tabs = `<nav class="tabs">${TABS.map(([k, l]) => `<a href="#/admin/${k}" class="${k === tab ? "on" : ""}">${l}</a>`).join("")}</nav>`;
  const wrap = (body) => page("Admin console", "Manage the directory, plans, requests and legacy records.", "", tabs + body);
  const opps = A.allOpps.slice().sort((a, b) => a.name.localeCompare(b.name));

  if (tab === "opportunities" && arg) {
    const o = arg === "new" ? { stages: [], sectors: [], founder_tags: [], type: "grant" } : opps.find((x) => x.id === arg);
    if (!o) return { html: wrap(`<div class="notice bad">Entry not found.</div>`) };
    return { html: wrap(`<form class="card" data-form="opp"><h2>${arg === "new" ? "Add opportunity" : "Edit opportunity"}</h2><div class="notice">Saving changes resets the entry to “Not yet checked”. Verify it again after confirming against the official source.</div>
      <div class="grid g2">${input("name", "Name", o.name, { req: true, max: 200 })}${input("provider", "Provider", o.provider, { req: true, max: 200 })}${select("type", "Type", Object.entries(TYPES), o.type, { blank: "" })}${input("source_url", "Official source URL (https)", o.source_url, { type: "url", req: true, max: 500 })}${input("amount_min", "Minimum amount (₹, optional)", o.amount_min ?? "", { type: "number" })}${input("amount_max", "Maximum amount (₹, optional)", o.amount_max ?? "", { type: "number" })}</div>
      ${area("summary", "Summary", o.summary, { max: 1000 })}${area("eligibility", "Who can apply", o.eligibility, { max: 1000 })}
      ${checks("stages", "Stages (none ticked = all)", STAGES, o.stages || [])}${checks("sectors", "Sectors (none ticked = all)", SECTORS, o.sectors || [])}${checks("founder_tags", "Required founder / registration condition (any one)", FOUNDER_TAGS, o.founder_tags || [])}
      <div class="row"><button class="btn primary" type="submit">Save</button><a class="btn" href="#/admin/opportunities">Cancel</a></div></form>`),
    submit: { async opp(form) { const d = formData(form, ["stages", "sectors", "founder_tags"]);
      if (safeUrl(d.source_url) === "#") return toast("Source URL must start with https://", true);
      if (!d.summary || !d.eligibility) return toast("Summary and eligibility are required.", true);
      const amt = (v) => v === "" ? null : Math.max(0, Math.round(num(v)));
      const row = { ...(arg === "new" ? { slug: slugify(d.name), is_published: false, states: [] } : { id: o.id }), ...d, amount_min: amt(d.amount_min), amount_max: amt(d.amount_max), verification_status: "unverified", verified_at: null, verified_by: null };
      if (arg === "new" && opps.some((x) => x.slug === row.slug)) return toast("An entry with this name already exists.", true);
      await store.upsert("v2_opportunities", row); toast("Saved as not yet checked" + (arg === "new" ? " and unpublished" : "")); await reload(); go("#/admin/opportunities"); } } };
  }
  if (tab === "opportunities") {
    const missing = SEED_OPPORTUNITIES.filter((s) => !opps.some((o) => o.slug === s.slug));
    const setStatus = async (id, patch) => { await store.update("v2_opportunities", { id }, patch); await reload(); };
    return { html: wrap(`<div class="row between mb"><span class="muted">${opps.length} entries · ${opps.filter((o) => o.verification_status === "verified").length} verified · ${opps.filter((o) => o.is_published === false).length} unpublished</span><div class="row">${missing.length ? `<button class="btn" data-act="seed">Import ${missing.length} starter entries (unverified)</button>` : ""}<a class="btn primary" href="#/admin/opportunities/new">Add opportunity</a></div></div>
      <div class="card"><div class="table-wrap"><table><thead><tr><th>Entry</th><th>Status</th><th>Actions</th></tr></thead><tbody>${opps.map((o) => `<tr><td><b>${esc(o.name)}</b><br><small>${esc(o.provider)} · <a href="${esc(safeUrl(o.source_url))}" target="_blank" rel="noopener noreferrer">official source ↗</a></small></td><td>${verifyBadge(o)}<br>${o.is_published === false ? '<span class="badge">Unpublished</span>' : '<span class="badge navy">Published</span>'}</td>
        <td><div class="row">${o.verification_status === "verified" ? `<button class="btn sm" data-act="outdated" data-id="${esc(o.id)}">Mark outdated</button>` : `<button class="btn sm primary" data-act="verify" data-id="${esc(o.id)}">Verify</button>`}<button class="btn sm" data-act="pub" data-id="${esc(o.id)}">${o.is_published === false ? "Publish" : "Unpublish"}</button><a class="btn sm" href="#/admin/opportunities/${esc(o.id)}">Edit</a></div></td></tr>`).join("")}</tbody></table></div></div>`),
    on: {
      async verify(el) { const o = opps.find((x) => x.id === el.dataset.id); if (!confirm(`Confirm that you opened the official source for “${o.name}” today and that the summary, eligibility and amounts shown match it.`)) return; await setStatus(o.id, { verification_status: "verified", verified_at: new Date().toISOString(), verified_by: S.user.id }); toast("Marked as verified"); },
      async outdated(el) { await setStatus(el.dataset.id, { verification_status: "outdated" }); },
      async pub(el) { const o = opps.find((x) => x.id === el.dataset.id); await setStatus(o.id, { is_published: o.is_published === false }); },
      async seed() { for (const s of missing) { const { id, ...row } = s; await store.upsert("v2_opportunities", store.mode === "local" ? s : row); } toast("Imported as unverified"); await reload(); },
    } };
  }
  if (tab === "plans") {
    const plans = A.allPlans.slice().sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
    return { html: wrap(`<div class="notice">Prices are for display in test mode. No payment gateway is connected.</div><div class="grid g3">${plans.map((p) => `<form class="card" data-form="plan" data-id="${esc(p.id)}"><h2>${esc(p.id)}</h2>${input("name", "Name", p.name, { max: 40 })}${input("price_inr", "Price (₹)", p.price_inr, { type: "number" })}${select("period", "Billing period", [["month", "Monthly"], ["year", "Yearly"]], p.period, { blank: "" })}${input("documents", "Document limit", p.limits.documents, { type: "number" })}${input("saved", "Saved opportunity limit", p.limits.saved, { type: "number" })}
      <label class="check"><input type="checkbox" name="deck" ${p.limits.deck ? "checked" : ""}>Pitch decks included</label><label class="check"><input type="checkbox" name="is_active" ${p.is_active !== false ? "checked" : ""} ${p.id === "free" ? "disabled" : ""}>Available to users</label><button class="btn primary" type="submit">Save plan</button></form>`).join("")}</div>`),
    submit: { async plan(form) { const p = plans.find((x) => x.id === form.dataset.id), fd = new FormData(form);
      const row = { ...p, name: String(fd.get("name")).trim(), price_inr: Number(fd.get("price_inr")), period: fd.get("period"), is_active: p.id === "free" ? true : fd.has("is_active"), limits: { ...p.limits, documents: Number(fd.get("documents")), saved: Number(fd.get("saved")), deck: fd.has("deck") } };
      const errs = validatePlan(row); if (errs.length) return toast(errs[0], true);
      await store.upsert("v2_plans", row); toast("Plan saved"); await reload(); } } };
  }
  if (tab === "claims") return { html: wrap(A.claims.length ? A.claims.map((c) => `<form class="card mb" data-form="claim" data-id="${esc(c.id)}"><div class="row between"><b>${c.amount_claimed != null ? inr(c.amount_claimed) : "No amount given"} · ${esc(c.account_ref || "no reference")}</b><small>${date(c.created_at)} · user ${esc(String(c.user_id).slice(0, 18))}</small></div><p>${esc(c.details)}</p><div class="grid g2">${select("status", "Status", [["open", "Open"], ["in_review", "In review"], ["settled", "Settled"], ["rejected", "Rejected"]], c.status, { blank: "" })}${input("admin_note", "Reply shown to the customer", c.admin_note || "", { max: 500 })}</div><p class="hint">Changing status only records the decision. Any payment is made manually outside this app.</p><button class="btn primary sm" type="submit">Update</button></form>`).join("") : `<div class="card empty">No legacy claims.</div>`),
    submit: { async claim(form) { const c = A.claims.find((x) => x.id === form.dataset.id), d = formData(form); await store.update("v2_legacy_claims", { id: c.id }, { status: d.status, admin_note: d.admin_note || null }); toast("Claim updated"); await reload(); } } };
  if (tab === "payments") {
    const P = A.unlinked, STATE = { unreconciled: ["Unreconciled", "warn"], evidence_requested: ["Evidence requested", "navy"], bank_confirmed: ["Funds received (bank evidence)", "ok"], not_received: ["Not received", "bad"] };
    const state = (k) => `<span class="badge ${(STATE[k] || STATE.unreconciled)[1]}">${esc((STATE[k] || STATE.unreconciled)[0])}</span>`;
    const legacy = (s) => `<span class="badge">${esc(s)} · not confirmed</span>`;
    const intro = `<div class="notice">These ${P.length} legacy payments are not linked to any customer (total ${inr(P.reduce((a, p) => a + Number(p.amount || 0), 0))}). A "created" or "rejected" record is not proof that money arrived. Record "Funds received" only after matching an entry on the bank statement. This screen never links a payment to a customer and never changes or deletes the payment record.</div>`;
    if (store.mode === "local") return { html: wrap(`<div class="notice info">Legacy payments are only available with the production database.</div>`) };
    if (arg) {
      const p = P.find((x) => x.id === arg); if (!p) return { html: wrap(`<div class="notice bad">Payment not found.</div>`) };
      const hist = A.recon.filter((r) => r.payment_id === p.id).sort((a, b) => b.id - a.id);
      return { html: wrap(`${intro}<div class="grid g2"><div class="card"><h2>${inr(p.amount)} · ${esc(p.provider || "unknown")}</h2><table><tbody>
        <tr><th>Recorded</th><td>${esc(new Date(p.created_at).toLocaleString("en-IN"))}</td></tr><tr><th>Legacy status</th><td>${legacy(p.status)}</td></tr><tr><th>Reconciliation</th><td>${state(p.recon_state)}</td></tr>
        <tr><th>Type / level</th><td>${esc(p.payment_type || "challenge")} · ${esc(p.level ?? "—")}</td></tr><tr><th>Buyer (as typed)</th><td>${esc(p.buyer_name || "—")}<br><small>${esc(p.buyer_email_masked || "no email")} · ${esc(p.buyer_phone_masked || "no phone")}</small></td></tr>
        <tr><th>UTR entered</th><td>${esc(p.utr_masked || "none")}</td></tr><tr><th>Gateway reference</th><td>${p.gateway_ref_present ? "present" : "none"}</td></tr><tr><th>Old admin note</th><td>${esc(p.admin_note || "—")}</td></tr><tr><th>Payment ID</th><td><small>${esc(p.id)}</small></td></tr></tbody></table></div>
        <form class="card" data-form="recon"><h2>Record a review step</h2>${select("action", "Action", [["note", "Add a note"], ["evidence_requested", "Evidence requested from buyer"], ["bank_confirmed", "Funds received (matched on bank statement)"], ["not_received", "Not received (checked bank statement)"], ["customer_proposed", "Propose the customer this belongs to (no link is made)"]], "note", { blank: "" })}
        ${area("note", "Note (what you checked)", "", { max: 1000 })}${input("evidence_ref", "Bank statement reference (required for funds received)", "", { max: 200 })}${input("email", "Customer email (only for proposing a customer)", "", { type: "email", max: 200 })}${input("confirm", "Type CONFIRM for decisions", "", { max: 10, hint: "Required for funds received, not received and proposing a customer." })}
        <button class="btn primary" type="submit">Record</button><p class="hint">Entries are permanent and show your account and the time.</p></form></div>
        <div class="card mt"><h2>History</h2>${hist.length ? `<div class="table-wrap"><table><thead><tr><th>When</th><th>Action</th><th>State</th><th>Evidence</th><th>Note</th><th>By</th></tr></thead><tbody>${hist.map((r) => `<tr><td>${esc(new Date(r.created_at).toLocaleString("en-IN"))}</td><td>${esc(r.action)}${r.proposed_user_id ? `<br><small>proposed ${esc(String(r.proposed_user_id).slice(0, 8))}…</small>` : ""}</td><td>${esc(r.prior_state)} → ${esc(r.new_state)}</td><td>${esc(r.evidence_ref || "—")}</td><td>${esc(r.note)}</td><td><small>${esc(String(r.admin_id).slice(0, 8))}…</small></td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">No review steps recorded yet.</p>`}</div>`),
      submit: { async recon(form) { const d = formData(form);
        if (!d.note || d.note.trim().length < 5) return toast("Write a note of at least 5 characters.", true);
        if (d.action === "bank_confirmed" && !d.evidence_ref) return toast("Add the bank statement reference.", true);
        if (["bank_confirmed", "not_received", "customer_proposed"].includes(d.action) && (d.confirm !== "CONFIRM" || !confirm(`Record "${d.action.replace("_", " ")}" for ${inr(p.amount)}? This entry is permanent.`))) return toast("Type CONFIRM and accept the prompt to record this decision.", true);
        await store.rpc("v2_admin_reconcile", { p_payment_id: p.id, p_action: d.action, p_note: d.note, p_evidence_ref: d.evidence_ref || null, p_proposed_email: d.email || null, p_confirm: d.confirm || null });
        toast("Recorded"); await reload(); go("#/admin/payments/" + p.id); } } };
    }
    return { html: wrap(`${intro}<div class="card"><div class="table-wrap"><table><thead><tr><th>Recorded</th><th>Amount</th><th>Legacy status</th><th>Buyer (masked)</th><th>UTR</th><th>Reconciliation</th><th></th></tr></thead><tbody>${P.map((p) => `<tr><td>${date(p.created_at)}</td><td>${inr(p.amount)}</td><td>${legacy(p.status)}</td><td><small>${esc(p.buyer_email_masked || "—")}</small></td><td><small>${esc(p.utr_masked || "none")}</small></td><td>${state(p.recon_state)}<br><small>${p.recon_events} steps</small></td><td><a class="btn sm" href="#/admin/payments/${esc(p.id)}">Review</a></td></tr>`).join("")}</tbody></table></div></div>`) };
  }
  if (tab === "lookup") {
    const L = A.lookup, show = (rows, cols) => rows?.length ? `<div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(typeof r[c] === "object" && r[c] ? JSON.stringify(r[c]) : r[c] ?? "—")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<p class="muted">None.</p>`;
    const res = !L ? "" : !L.data ? `<div class="notice">No customer profile found for that email. The search was logged.</div>` : `<div class="card mt"><h2>${esc(L.data.profile.full_name || "Customer")}</h2><p><small>${esc(L.data.profile.email)} · phone ${esc(L.data.profile.phone || "—")} · PAN ${esc(L.data.profile.pan || "—")} · UPI ${esc(L.data.profile.upi_id || "—")} · ${L.data.profile.is_banned ? "banned" : "not banned"} · payouts ${L.data.profile.payout_locked ? "locked" : "unlocked"}</small></p>
      <h3>Accounts</h3>${show(L.data.accounts, ["level", "status", "initial_balance", "balance", "started_at", "result_reason"])}<h3>Payments</h3>${show(L.data.payments, ["created_at", "amount", "status", "provider", "utr"])}<h3>Payouts</h3>${show(L.data.payouts, ["requested_at", "payout_amount", "status", "utr", "processed_at"])}<h3>Claims</h3>${show(L.data.claims, ["created_at", "status", "amount_claimed", "account_ref"])}</div>`;
    return { html: wrap(`<div class="notice">Read-only lookup of one customer's legacy records for support. Phone, PAN and UPI are masked. Every search is logged with your account and reason.</div>
      <form class="card" data-form="lookup"><div class="grid g2">${input("email", "Customer email", L?.email || "", { type: "email", req: true, max: 200 })}${input("reason", "Reason (e.g. claim or support ticket)", "", { req: true, max: 500 })}</div><button class="btn primary" type="submit">Look up</button></form>${res}`),
      submit: { async lookup(form) { const d = formData(form); if (!d.reason || d.reason.trim().length < 5) return toast("Give a reason of at least 5 characters.", true);
        const data = await store.rpc("v2_admin_customer_lookup", { p_email: d.email, p_reason: d.reason }); A.lookup = { email: d.email, data }; go("#/admin/lookup"); } } };
  }
  if (tab === "audit") {
    const rows = (list, cols) => list.length ? `<div class="table-wrap"><table><thead><tr>${cols.map(([, l]) => `<th>${l}</th>`).join("")}</tr></thead><tbody>${list.slice().sort((a, b) => b.id - a.id).slice(0, 100).map((r) => `<tr>${cols.map(([k]) => `<td><small>${esc(k === "created_at" ? new Date(r[k]).toLocaleString("en-IN") : Array.isArray(r[k]) ? r[k].join(", ") : typeof r[k] === "object" && r[k] ? JSON.stringify(r[k]) : k.endsWith("_id") && r[k] ? String(r[k]).slice(0, 8) + "…" : r[k] ?? "—")}</small></td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<p class="muted">No entries.</p>`;
    return { html: wrap(`<div class="card"><h2>Customer lookups</h2>${rows(A.access, [["created_at", "When"], ["admin_id", "Admin"], ["target_ref", "Searched"], ["reason", "Reason"]])}</div>
      <div class="card mt"><h2>Profile changes</h2>${rows(A.profileAudit, [["created_at", "When"], ["profile_id", "Profile"], ["changed_fields", "Fields"], ["old_values", "Before"], ["new_values", "After"], ["db_role", "Via"]])}</div>
      <div class="card mt"><h2>Payment reconciliation</h2>${rows(A.recon, [["created_at", "When"], ["payment_id", "Payment"], ["action", "Action"], ["new_state", "State"], ["admin_id", "Admin"]])}</div>`) };
  }
  if (tab === "requests") return { html: wrap(A.requests.length ? `<div class="card"><div class="table-wrap"><table><thead><tr><th>When</th><th>User</th><th>Type</th><th>Status</th><th></th></tr></thead><tbody>${A.requests.map((r) => `<tr><td>${date(r.created_at)}</td><td>${esc(String(r.user_id).slice(0, 18))}</td><td>${r.kind === "export" ? "Data export (self-service)" : "Workspace data deleted (self-service)"}</td><td><span class="badge ${r.status === "open" ? "warn" : "ok"}">${esc(r.status)}</span></td><td>${r.status === "open" ? `<button class="btn sm" data-act="done" data-id="${esc(r.id)}">Mark reviewed</button>` : ""}</td></tr>`).join("")}</tbody></table></div></div>` : `<div class="card empty">No data requests.</div>`),
    on: { async done(el) { const r = A.requests.find((x) => String(x.id) === el.dataset.id); await store.update("v2_data_requests", { id: r.id }, { status: "done" }); await reload(); } } };
  if (tab === "errors") return { html: wrap(A.errors.length ? `<div class="card"><div class="table-wrap"><table><thead><tr><th>When</th><th>Message</th><th>Page</th></tr></thead><tbody>${A.errors.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 100).map((e) => `<tr><td>${esc(new Date(e.created_at).toLocaleString("en-IN"))}</td><td>${esc(e.message)}</td><td>${esc(e.url || "")}</td></tr>`).join("")}</tbody></table></div></div>` : `<div class="card empty">No errors recorded.</div>`) };

  const open = (a) => a.filter((x) => x.status === "open").length;
  return { html: wrap(`${store.mode === "local" ? `<div class="notice info">Staging build: figures below count only records stored in this browser.</div>` : ""}<div class="grid g4">
    <div class="card"><div class="stat-l">Directory entries</div><div class="stat">${opps.length}</div><small>${opps.filter((o) => o.verification_status !== "verified").length} awaiting verification</small></div>
    <div class="card"><div class="stat-l">Paid-plan users (test)</div><div class="stat">${A.subs.filter((s) => s.status === "active" && s.plan_id !== "free").length}</div><small>mock subscriptions, no revenue</small></div>
    <div class="card"><div class="stat-l">Open legacy claims</div><div class="stat">${open(A.claims)}</div><small>${A.claims.length} total</small></div>
    <div class="card"><div class="stat-l">Unlinked legacy payments</div><div class="stat">${A.unlinked.length}</div><small>${A.unlinked.filter((p) => p.recon_state === "unreconciled").length} not yet reviewed</small></div>
    <div class="card"><div class="stat-l">Errors logged</div><div class="stat">${A.errors.length}</div><small>${open(A.requests)} data requests to review</small></div></div>
    <div class="card mt"><h2>Before launch</h2><ul class="tight"><li>Verify each directory entry against its official source.</li><li>Have the draft policies reviewed by a lawyer.</li><li>Configure the AI provider key if AI drafting is wanted.</li><li>Real payments are not built; plans run in test mode only.</li></ul></div>`) };
}
