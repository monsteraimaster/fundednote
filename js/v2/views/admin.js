import { esc, inr, safeUrl, slugify, num } from "../util.js";
import { page, input, area, select, checks, verifyBadge, formData, date } from "../ui.js";
import { STAGES, SECTORS, FOUNDER_TAGS, TYPES } from "../data/options.js";
import { SEED_OPPORTUNITIES } from "../data/opportunities.js";
import { validatePlan } from "../plans.js";
const TABS = [["overview", "Overview"], ["opportunities", "Opportunities"], ["plans", "Plans"], ["claims", "Legacy claims"], ["requests", "Data requests"], ["errors", "Errors"]];

export async function loadAdmin(store) {
  const [claims, requests, errors, subs] = await Promise.all(["v2_legacy_claims", "v2_data_requests", "v2_error_log", "v2_subscriptions"].map((t) => store.list(t).catch(() => [])));
  const allOpps = await store.list("v2_opportunities"), allPlans = await store.list("v2_plans");
  return { claims, requests, errors, subs, allOpps, allPlans };
}
export function admin(ctx, tab = "overview", arg) {
  const { S, store, toast, reload, go } = ctx, A = S.admin;
  if (!S.user.is_admin || !A) return { html: page("Admin", "", "", `<div class="notice bad">You do not have admin access.</div>`) };
  const tabs = `<nav class="tabs">${TABS.map(([k, l]) => `<a href="#/admin/${k}" class="${k === tab ? "on" : ""}">${l}</a>`).join("")}</nav>`;
  const wrap = (body) => page("Admin console", "Manage the directory, plans and requests.", `<a class="btn" href="/admin">Legacy records admin ↗</a>`, tabs + body);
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
  if (tab === "requests") return { html: wrap(A.requests.length ? `<div class="card"><div class="table-wrap"><table><thead><tr><th>When</th><th>User</th><th>Type</th><th>Status</th><th></th></tr></thead><tbody>${A.requests.map((r) => `<tr><td>${date(r.created_at)}</td><td>${esc(String(r.user_id).slice(0, 18))}</td><td>${r.kind === "export" ? "Data export (self-service)" : "Workspace data deleted (self-service)"}</td><td><span class="badge ${r.status === "open" ? "warn" : "ok"}">${esc(r.status)}</span></td><td>${r.status === "open" ? `<button class="btn sm" data-act="done" data-id="${esc(r.id)}">Mark reviewed</button>` : ""}</td></tr>`).join("")}</tbody></table></div></div>` : `<div class="card empty">No data requests.</div>`),
    on: { async done(el) { const r = A.requests.find((x) => String(x.id) === el.dataset.id); await store.update("v2_data_requests", { id: r.id }, { status: "done" }); await reload(); } } };
  if (tab === "errors") return { html: wrap(A.errors.length ? `<div class="card"><div class="table-wrap"><table><thead><tr><th>When</th><th>Message</th><th>Page</th></tr></thead><tbody>${A.errors.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 100).map((e) => `<tr><td>${esc(new Date(e.created_at).toLocaleString("en-IN"))}</td><td>${esc(e.message)}</td><td>${esc(e.url || "")}</td></tr>`).join("")}</tbody></table></div></div>` : `<div class="card empty">No errors recorded.</div>`) };

  const open = (a) => a.filter((x) => x.status === "open").length;
  return { html: wrap(`${store.mode === "local" ? `<div class="notice info">Staging build: figures below count only records stored in this browser.</div>` : ""}<div class="grid g4">
    <div class="card"><div class="stat-l">Directory entries</div><div class="stat">${opps.length}</div><small>${opps.filter((o) => o.verification_status !== "verified").length} awaiting verification</small></div>
    <div class="card"><div class="stat-l">Paid-plan users (test)</div><div class="stat">${A.subs.filter((s) => s.status === "active" && s.plan_id !== "free").length}</div><small>mock subscriptions, no revenue</small></div>
    <div class="card"><div class="stat-l">Open legacy claims</div><div class="stat">${open(A.claims)}</div><small>${A.claims.length} total</small></div>
    <div class="card"><div class="stat-l">Errors logged</div><div class="stat">${A.errors.length}</div><small>${open(A.requests)} data requests to review</small></div></div>
    <div class="card mt"><h2>Before launch</h2><ul class="tight"><li>Verify each directory entry against its official source.</li><li>Have the draft policies reviewed by a lawyer.</li><li>Configure the AI provider key if AI drafting is wanted.</li><li>Real payments are not built; plans run in test mode only.</li></ul></div>`) };
}
