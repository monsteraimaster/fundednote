import { DEFAULT_PLANS } from "./plans.js";
import { esc, inr } from "./util.js";
const el = document.getElementById("plans");
if (el) el.innerHTML = DEFAULT_PLANS.map((p) => `<div class="card"><h3>${esc(p.name)}</h3><div class="price">${p.price_inr ? inr(p.price_inr) : "Free"}<small class="muted"> / ${esc(p.period)}${p.price_inr ? " planned · free in beta" : ""}</small></div>
<ul class="tight muted"><li>${p.limits.documents} saved documents</li><li>${p.limits.saved} saved opportunities</li><li>PDF and Word export</li><li>${p.limits.deck ? "Pitch deck drafts" : "No pitch deck drafts"}</li></ul>
<a class="btn ${p.id === "pro" ? "primary" : ""} mt" href="/app#/billing">${p.price_inr ? "Try free in beta" : "Start free"}</a></div>`).join("");
