import { esc, slugify } from "../util.js";
import { page, input, area, download, formData, date } from "../ui.js";
import { matchOpportunities } from "../match.js";
import { activePlan, can } from "../plans.js";
import { generatePlan, planInputsMissing, countTodos, sanitizeDoc } from "../plan.js";
import { generateDeck } from "../deck.js";
import { TEMPLATES, fillTemplate } from "../templates.js";
import { buildPdf } from "../export-pdf.js";
import { buildDocx, DOCX_MIME } from "../export-docx.js";
import { aiGenerate } from "../ai.js";
import { CONFIG } from "../config.js";
const KIND = { plan: "Business plan", deck: "Pitch deck", template: "Template" };

export function create({ S, store, toast, reload, go }) {
  const plan = activePlan(S.plans, S.sub), missing = planInputsMissing(S.profile), deckOk = can(plan, "pitch_deck"), room = can(plan, "create_document", { documents: S.docs.length });
  const aiOn = !!S.db;
  async function make(kind, useAi) {
    if (!room.ok) return toast(room.reason, true);
    if (kind === "deck" && !deckOk.ok) return toast(deckOk.reason, true);
    const matches = matchOpportunities(S.profile, S.opps).filter((m) => !m.blocked);
    let doc;
    if (useAi) { toast("Drafting with AI…"); const r = await aiGenerate({ db: S.db, fnName: CONFIG.AI_FUNCTION, kind, profile: S.profile, matches }); if (!r.ok) return toast(r.reason + " Use the standard draft instead.", true); doc = { ...r.doc, landscape: kind === "deck" }; }
    else doc = kind === "deck" ? generateDeck(S.profile, matches) : generatePlan(S.profile, matches);
    const row = await store.upsert("v2_documents", { user_id: S.user.id, kind, title: doc.title, content: doc });
    await reload(); go("#/doc/" + row.id);
  }
  const card = (kind, title, text, locked) => `<div class="card"><h2>${title}</h2><p class="muted">${text}</p>${locked ? `<div class="notice">${esc(locked)} <a href="#/billing">See plans</a></div>` : `<div class="row"><button class="btn primary" data-act="make" data-kind="${kind}">Create standard draft</button><button class="btn" data-act="make" data-kind="${kind}" data-ai="1" ${aiOn ? "" : "disabled"}>Draft with AI</button></div>
    <p class="hint">${aiOn ? "AI drafting sends your profile text to an AI model provider. It works only once the provider is configured; otherwise use the standard draft." : "AI drafting is not available in this staging build (it needs the server function and an AI provider key)."}</p>`}</div>`;
  return { html: page("Create a document", "Drafts are built only from what you entered in your profile.", "", `
    ${missing.length ? `<div class="notice">Your profile is missing: ${esc(missing.join(", "))}. These parts will be marked “To complete”. <a href="#/profile">Update profile</a></div>` : ""}
    ${room.ok ? "" : `<div class="notice bad">${esc(room.reason)} Delete a document or <a href="#/billing">change plan</a>.</div>`}
    <div class="grid g2">${card("plan", "Business plan", "12 sections: summary, problem, solution, market, model, go-to-market, operations, financial snapshot, funding, risks and milestones.")}
    ${card("deck", "Pitch deck", "10-slide outline in landscape format, ready to edit and export.", deckOk.ok ? "" : deckOk.reason)}</div>
    <div class="card mt flat"><h3>Need a standard document?</h3><p class="muted" style="margin:0">NDA, invoice, investor update and more are under <a href="#/templates">Templates</a>.</p></div>`),
  on: { make: (el) => make(el.dataset.kind, !!el.dataset.ai) } };
}

export function documents({ S, store, reload }) {
  const rows = S.docs.slice().sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  return { html: page("Documents", "Your saved drafts.", `<a class="btn primary" href="#/create">New document</a>`, rows.length ? `<div class="card"><div class="table-wrap"><table><thead><tr><th>Title</th><th>Type</th><th>Updated</th><th></th></tr></thead><tbody>${rows.map((d) => `<tr><td><a href="#/doc/${esc(d.id)}"><b>${esc(d.title)}</b></a></td><td><span class="badge navy">${KIND[d.kind] || esc(d.kind)}</span> ${d.content?.generator === "ai" ? '<span class="badge">AI draft</span>' : ""}</td><td>${date(d.updated_at)}</td><td class="row"><a class="btn sm" href="#/doc/${esc(d.id)}">Open</a><button class="btn sm danger" data-act="del" data-id="${esc(d.id)}">Delete</button></td></tr>`).join("")}</tbody></table></div></div>` : `<div class="card empty">No documents yet.<br><a class="btn primary mt" href="#/create">Create your first draft</a></div>`),
  on: { async del(el) { if (!confirm("Delete this document? This cannot be undone.")) return; await store.remove("v2_documents", { id: el.dataset.id, user_id: S.user.id }); await reload(); } } };
}

export function doc({ S, store, toast, reload, go }, id) {
  const row = S.docs.find((d) => d.id === id);
  if (!row) return { html: page("Document not found", "", `<a class="btn" href="#/documents">Back to documents</a>`, "") };
  const c = row.content, todos = countTodos(c);
  const read = (form) => { const fd = new FormData(form), n = c.sections.length, sections = [];
    for (let i = 0; i < n; i++) sections.push({ heading: String(fd.get("h" + i) || ""), paragraphs: String(fd.get("p" + i) || "").split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean), bullets: String(fd.get("b" + i) || "").split("\n").map((x) => x.trim()).filter(Boolean) });
    return sanitizeDoc({ ...c, title: String(fd.get("title") || "Untitled"), subtitle: String(fd.get("subtitle") || ""), sections }); };
  const form = () => document.querySelector('form[data-form="doc"]');
  const name = (d) => slugify(d.title) || "document";
  return { html: page(row.title, `${KIND[row.kind]} · updated ${date(row.updated_at)}`, `<button class="btn" data-act="pdf">Download PDF</button><button class="btn" data-act="docx">Download Word</button><button class="btn primary" data-act="save">Save</button>`, `
    <div class="notice">${c.generator === "ai" ? "AI-generated draft. " : "Draft. "}Review every section before sharing. This is not financial or legal advice.${todos ? ` <b>${todos} item${todos > 1 ? "s" : ""} marked “To complete”.</b>` : ""}</div>
    <form data-form="doc"><div class="card mb"><div class="grid g2">${input("title", "Title", c.title, { max: 200 })}${input("subtitle", "Subtitle", c.subtitle, { max: 300 })}</div></div>
    ${c.sections.map((s, i) => `<div class="doc-sec"><label class="sr" for="h${i}">Heading</label><input id="h${i}" name="h${i}" type="text" maxlength="200" value="${esc(s.heading)}">
      <label for="p${i}">Text <span class="muted">(blank line between paragraphs)</span></label><textarea id="p${i}" name="p${i}" rows="${Math.min(10, 2 + s.paragraphs.length * 2)}">${esc(s.paragraphs.join("\n\n"))}</textarea>
      <label for="b${i}" class="mt">Bullet points <span class="muted">(one per line)</span></label><textarea id="b${i}" name="b${i}" rows="${Math.min(8, 1 + s.bullets.length)}">${esc(s.bullets.join("\n"))}</textarea></div>`).join("")}</form>
    <div class="row between"><a class="btn" href="#/documents">Back</a><button class="btn danger" data-act="del">Delete document</button></div>`),
  on: {
    async save() { const d = read(form()); await store.upsert("v2_documents", { id: row.id, user_id: S.user.id, kind: row.kind, title: d.title, content: d }); toast("Saved"); await reload(); },
    pdf() { const d = read(form()); download(buildPdf(d).bytes, name(d) + ".pdf", "application/pdf"); },
    docx() { const d = read(form()); download(buildDocx(d), name(d) + ".docx", DOCX_MIME); },
    async del() { if (!confirm("Delete this document? This cannot be undone.")) return; await store.remove("v2_documents", { id: row.id, user_id: S.user.id }); await reload(); go("#/documents"); },
  }, submit: { doc() {} } };
}

export function templates({ S, store, toast, reload, go }, id) {
  const tpl = TEMPLATES.find((t) => t.id === id);
  if (!tpl) return { html: page("Templates", "Fill in the blanks to create an editable draft.", "", `<div class="notice">Templates are general drafts, not legal advice. Have a qualified professional review them before use.</div><div class="grid g3">${TEMPLATES.map((t) => `<div class="card"><span class="badge navy">${esc(t.category)}</span><h3 class="mt">${esc(t.name)}</h3><p class="muted small">${t.fields.length} fields</p><a class="btn sm primary" href="#/templates/${t.id}">Use template</a></div>`).join("")}</div>`) };
  const pre = { business_name: S.profile.business_name, date: new Date().toLocaleDateString("en-IN"), what: S.profile.tagline, problem: S.profile.problem, solution: S.profile.solution, traction: S.profile.traction };
  return { html: page(tpl.name, "Fields left empty appear as a blank line in the draft.", `<a class="btn" href="#/templates">All templates</a>`, `<form data-form="tpl" class="card"><div class="grid g2">${tpl.fields.map((f) => f.key.length > 0 && ["purpose", "highlights", "lowlights", "asks", "roles", "item", "bank", "problem", "solution", "traction", "use"].includes(f.key) ? area(f.key, f.label, pre[f.key] || "", { ph: f.placeholder }) : input(f.key, f.label, pre[f.key] || "", { ph: f.placeholder })).join("")}</div><button class="btn primary" type="submit">Create draft</button></form>`),
  submit: { async tpl(form) {
    const ok = can(activePlan(S.plans, S.sub), "create_document", { documents: S.docs.length }); if (!ok.ok) return toast(ok.reason, true);
    const { doc: d } = fillTemplate(tpl, formData(form));
    const row = await store.upsert("v2_documents", { user_id: S.user.id, kind: "template", title: d.title, content: d }); await reload(); go("#/doc/" + row.id);
  } } };
}
