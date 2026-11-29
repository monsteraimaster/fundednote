import { esc, inrShort, safeUrl, num } from "../util.js";
import { page, input, area, select, checks, verifyBadge, amountRange, formData, date } from "../ui.js";
import { STAGES, SECTORS, ENTITIES, FOUNDER_TAGS, STATES, TYPES, label } from "../data/options.js";
import { matchOpportunities, profileCompleteness } from "../match.js";
import { activePlan, can } from "../plans.js";

export function dashboard({ S }) {
  const pc = profileCompleteness(S.profile), plan = activePlan(S.plans, S.sub);
  const top = pc >= 30 ? matchOpportunities(S.profile, S.opps).filter((m) => !m.blocked).slice(0, 3) : [];
  const steps = [["Complete your business profile", pc === 100, "#/profile"], ["Review your funding matches", S.saved.length > 0, "#/opportunities"], ["Create a business plan draft", S.docs.some((d) => d.kind === "plan"), "#/create"], ["Download it as PDF or Word", false, "#/documents"]];
  return { html: page("Dashboard", S.profile.business_name ? `Workspace for ${S.profile.business_name}` : "Welcome to your funding workspace", `<a class="btn primary" href="#/create">New document</a>`, `
  <div class="grid g4 mb">
    <div class="card"><div class="stat-l">Profile complete</div><div class="stat">${pc}%</div><div class="bar mt"><i style="width:${pc}%"></i></div></div>
    <div class="card"><div class="stat-l">Saved opportunities</div><div class="stat">${S.saved.length}</div><small>of ${plan.limits.saved} on ${esc(plan.name)}</small></div>
    <div class="card"><div class="stat-l">Documents</div><div class="stat">${S.docs.length}</div><small>of ${plan.limits.documents} on ${esc(plan.name)}</small></div>
    <div class="card"><div class="stat-l">Directory</div><div class="stat">${S.opps.length}</div><small>${S.opps.filter((o) => o.verification_status === "verified").length} checked by our team</small></div>
  </div>
  <div class="grid g2">
    <div class="card"><h2>Next steps</h2>${steps.map(([t, done, href], i) => `<div class="row between" style="padding:.5rem 0;border-bottom:1px solid var(--n-100)"><span>${done ? '<span class="badge ok">Done</span>' : `<span class="badge">${i + 1}</span>`} ${esc(t)}</span><a class="btn sm" href="${href}">Open</a></div>`).join("")}</div>
    <div class="card"><h2>Your top matches</h2>${top.length ? top.map((m) => `<div class="row" style="padding:.5rem 0;border-bottom:1px solid var(--n-100)"><div class="score ${m.score >= 75 ? "" : m.score >= 50 ? "mid" : "low"}">${m.score}</div><div class="grow"><b>${esc(m.opp.name)}</b><br><small>${esc(TYPES[m.opp.type] || m.opp.type)} · ${esc(amountRange(m.opp))}</small></div>${verifyBadge(m.opp)}</div>`).join("") + `<a class="btn sm mt" href="#/opportunities">See all matches</a>` : `<div class="empty">Add your stage and sector to your profile to see matches.<br><a class="btn sm mt" href="#/profile">Complete profile</a></div>`}</div>
  </div>`) };
}

export function profile({ S, store, toast, reload }) {
  const p = S.profile;
  return { html: page("Business profile", "Used for matching and to draft your documents. Only you can see it.", "", `
  <form data-form="profile" class="grid g2">
    <div class="card"><h2>Basics</h2>${input("business_name", "Business name", p.business_name, { max: 120 })}${input("tagline", "One-line description", p.tagline, { max: 160 })}
      <div class="grid g2">${select("stage", "Stage", STAGES, p.stage)}${select("sector", "Sector", SECTORS, p.sector)}${select("state", "State / UT", STATES, p.state)}${select("entity", "Legal form", ENTITIES, p.entity)}</div>
      ${checks("founder_tags", "Tick all that apply", FOUNDER_TAGS, p.founder_tags || [])}
      <div class="grid g2">${input("funding_needed", "Funding needed (₹)", p.funding_needed, { type: "number" })}${input("team_size", "Team size", p.team_size, { type: "number" })}${input("monthly_revenue", "Monthly revenue (₹)", p.monthly_revenue, { type: "number" })}${input("monthly_expenses", "Monthly expenses (₹)", p.monthly_expenses, { type: "number" })}</div></div>
    <div class="card"><h2>Your business in your words</h2>${area("description", "What does the business do?", p.description)}${area("problem", "Problem you solve", p.problem)}${area("solution", "Your solution", p.solution)}${area("customers", "Target customers", p.customers)}${area("revenue_model", "How you make money", p.revenue_model)}</div>
    <div class="card"><h2>More detail (optional)</h2>${area("competitors", "Competitors / alternatives", p.competitors)}${area("marketing", "How you reach customers", p.marketing)}${area("team", "Team and experience", p.team)}${area("traction", "Traction so far", p.traction, { hint: "Only enter real figures. They are copied into your documents as written." })}</div>
    <div class="card"><h2>Funding and plans (optional)</h2>${area("use_of_funds", "Use of funds", p.use_of_funds, { hint: "One item per line." })}${area("milestones", "Milestones for the next 12 months", p.milestones, { hint: "One per line." })}${area("risks", "Key risks", p.risks, { hint: "One per line." })}
      <button class="btn primary" type="submit">Save profile</button></div>
  </form>`),
  submit: { async profile(form) {
    const d = formData(form, ["founder_tags"]);
    for (const k of ["funding_needed", "team_size", "monthly_revenue", "monthly_expenses"]) d[k] = d[k] === "" ? "" : Math.max(0, num(d[k]));
    await store.upsert("v2_business_profiles", { user_id: S.user.id, data: d }); toast("Profile saved"); await reload();
  } } };
}

const F = { q: "", type: "", status: "", saved: false };
export function opportunities({ S, store, toast, reload }) {
  const hasProfile = !!(S.profile.stage || S.profile.sector);
  const savedIds = new Set(S.saved.map((s) => s.opportunity_id));
  const list = () => {
    const q = F.q.toLowerCase();
    const ms = matchOpportunities(S.profile, S.opps).filter(({ opp: o }) => (!F.type || o.type === F.type) && (!F.status || o.verification_status === F.status) && (!F.saved || savedIds.has(o.id)) && (!q || (o.name + " " + o.provider + " " + o.summary).toLowerCase().includes(q)));
    if (!hasProfile) ms.sort((a, b) => a.opp.name.localeCompare(b.opp.name));
    if (!ms.length) return `<div class="card empty">No opportunities match these filters.</div>`;
    return ms.map((m) => { const o = m.opp, sv = savedIds.has(o.id); return `<article class="card mb"><div class="row" style="align-items:flex-start">
      ${hasProfile ? `<div class="score ${m.score >= 75 ? "" : m.score >= 50 ? "mid" : "low"}" title="Fit score out of 100">${m.score}</div>` : ""}
      <div class="grow"><div class="row between"><h3 style="margin:0">${esc(o.name)}</h3>${verifyBadge(o)}</div>
        <div class="small muted">${esc(o.provider)}</div>
        <div class="row" style="margin:.5rem 0"><span class="badge navy">${esc(TYPES[o.type] || o.type)}</span><span class="badge">${esc(amountRange(o))}</span>${(o.stages || []).length ? `<span class="badge">${esc(o.stages.map((s) => label(STAGES, s)).join(", "))}</span>` : ""}</div>
        <p>${esc(o.summary)}</p><p class="small"><b>Who can apply:</b> ${esc(o.eligibility)}</p>
        ${hasProfile ? `<details class="small"><summary>Why this score</summary>${m.blocked ? `<p class="notice" style="margin:.5rem 0">You may not be eligible: this scheme needs a condition you have not ticked in your profile.</p>` : ""}<ul class="tight">${m.reasons.map((r) => `<li>✓ ${esc(r)}</li>`).join("")}${m.gaps.map((g) => `<li>✗ ${esc(g)}</li>`).join("")}</ul></details>` : ""}
        <div class="row mt"><a class="btn sm navy" href="${esc(safeUrl(o.source_url))}" target="_blank" rel="noopener noreferrer">Official source ↗</a><button class="btn sm" data-act="save" data-id="${esc(o.id)}">${sv ? "★ Saved" : "☆ Save"}</button></div>
      </div></div></article>`; }).join("");
  };
  return { html: page("Funding opportunities", "Summaries of public schemes. Always confirm details on the official source before applying.", "", `
    ${hasProfile ? "" : `<div class="notice info">Add your stage and sector in <a href="#/profile">your profile</a> to see a fit score for each scheme.</div>`}
    <div class="notice">“Not yet checked” means our team has not confirmed the entry against its official source. A fit score is an estimate, not an eligibility decision.</div>
    <div class="card flat mb"><div class="grid g4"><div class="field" style="margin:0"><label for="q">Search</label><input id="q" type="search" data-f="q" value="${esc(F.q)}" placeholder="Name or provider"></div>
      <div class="field" style="margin:0"><label for="ft">Type</label><select id="ft" data-f="type"><option value="">All types</option>${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${F.type === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></div>
      <div class="field" style="margin:0"><label for="fs">Status</label><select id="fs" data-f="status"><option value="">Any status</option>${[["verified", "Checked by our team"], ["unverified", "Not yet checked"], ["outdated", "Possibly outdated"]].map(([k, v]) => `<option value="${k}" ${F.status === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
      <label class="check" style="align-self:end;margin-bottom:.6rem"><input type="checkbox" data-f="saved" ${F.saved ? "checked" : ""}>Saved only</label></div></div>
    <div id="opp-list">${list()}</div>`),
  input(e) { const k = e.target.dataset.f; if (!k) return; F[k] = e.target.type === "checkbox" ? e.target.checked : e.target.value; document.getElementById("opp-list").innerHTML = list(); },
  on: { async save(el) {
    const id = el.dataset.id;
    if (savedIds.has(id)) await store.remove("v2_saved_opportunities", { user_id: S.user.id, opportunity_id: id });
    else { const ok = can(activePlan(S.plans, S.sub), "save_opportunity", { saved: S.saved.length }); if (!ok.ok) return toast(ok.reason, true); await store.upsert("v2_saved_opportunities", { user_id: S.user.id, opportunity_id: id }); }
    await reload();
  } } };
}
