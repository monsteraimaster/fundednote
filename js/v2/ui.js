import { esc, inrShort } from "./util.js";
export const date = (s) => s ? new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
export const page = (title, sub, actions, body) => `<div class="page-h"><div><h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ""}</div><div class="row">${actions || ""}</div></div>${body}`;
export const input = (name, lab, val = "", { type = "text", ph = "", hint = "", req = false, max = 300, attrs = "" } = {}) => `<div class="field"><label for="f-${name}">${esc(lab)}</label><input id="f-${name}" name="${name}" type="${type}" value="${esc(val ?? "")}" placeholder="${esc(ph)}" ${type === "number" ? 'min="0" step="any"' : `maxlength="${max}"`} ${req ? "required" : ""} ${attrs}>${hint ? `<div class="hint">${esc(hint)}</div>` : ""}</div>`;
export const area = (name, lab, val = "", { ph = "", hint = "", max = 1500, rows = 3 } = {}) => `<div class="field"><label for="f-${name}">${esc(lab)}</label><textarea id="f-${name}" name="${name}" rows="${rows}" maxlength="${max}" placeholder="${esc(ph)}">${esc(val ?? "")}</textarea>${hint ? `<div class="hint">${esc(hint)}</div>` : ""}</div>`;
export const select = (name, lab, opts, val = "", { blank = "Select…" } = {}) => `<div class="field"><label for="f-${name}">${esc(lab)}</label><select id="f-${name}" name="${name}">${blank ? `<option value="">${esc(blank)}</option>` : ""}${opts.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${v === val ? "selected" : ""}>${esc(l)}</option>`; }).join("")}</select></div>`;
export const checks = (name, lab, opts, vals = []) => `<div class="field"><label>${esc(lab)}</label><div class="grid g2" style="gap:.1rem .8rem">${opts.map(([v, l]) => `<label class="check"><input type="checkbox" name="${name}" value="${esc(v)}" ${vals.includes(v) ? "checked" : ""}>${esc(l)}</label>`).join("")}</div></div>`;
export function verifyBadge(o) {
  if (o.verification_status === "verified") return `<span class="badge ok" title="Checked against the official source by our team">✓ Checked ${esc(date(o.verified_at))}</span>`;
  if (o.verification_status === "outdated") return `<span class="badge bad">Possibly outdated</span>`;
  return `<span class="badge warn" title="Not yet checked by our team against the official source">Not yet checked</span>`;
}
export const amountRange = (o) => o.amount_min && o.amount_max ? `${inrShort(o.amount_min)} – ${inrShort(o.amount_max)}` : o.amount_max ? `Up to ${inrShort(o.amount_max)}` : o.amount_min ? `From ${inrShort(o.amount_min)}` : "Amount varies";
export function download(bytes, filename, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime })), a = document.createElement("a");
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export const formData = (form, multi = []) => { const fd = new FormData(form), out = {}; for (const k of new Set(fd.keys())) out[k] = multi.includes(k) ? fd.getAll(k) : String(fd.get(k)).trim(); for (const k of multi) out[k] ??= []; return out; };
