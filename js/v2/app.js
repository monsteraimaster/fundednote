import { CONFIG } from "./config.js";
import { esc } from "./util.js";
import { createLocalStore, createSupabaseStore } from "./store.js";
import { localAuth, supabaseAuth } from "./auth.js";
import { createMonitor } from "./monitor.js";
import { dashboard, profile, opportunities } from "./views/core.js";
import { create, documents, doc, templates } from "./views/docs.js";
import { calculators, billing, privacy, legacy, loadLegacy } from "./views/tools.js";
import { admin, loadAdmin } from "./views/admin.js";

const ROUTES = { dashboard, profile, opportunities, create, documents, doc, templates, calculators, billing, privacy, legacy, admin };
const NAV = [["Workspace", [["dashboard", "Dashboard"], ["profile", "Business profile"], ["opportunities", "Opportunities"]]], ["Documents", [["create", "Create"], ["documents", "My documents"], ["templates", "Templates"]]], ["Tools", [["calculators", "Calculators"]]], ["Account", [["billing", "Plan"], ["privacy", "Privacy"], ["legacy", "Past account records"]]]];
const root = document.getElementById("root"), toastEl = document.getElementById("toast");
const S = { user: null, db: null, profile: {}, opps: [], docs: [], saved: [], plans: [], sub: null, privacy: null, claims: [], legacy: null, admin: null };
let auth, store, view = null, toastT;

function toast(msg, bad = false) { toastEl.textContent = msg; toastEl.className = bad ? "bad" : ""; toastEl.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (toastEl.hidden = true), bad ? 6000 : 3000); }
const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
const monitor = createMonitor({ store: { insert: (...a) => store.insert(...a) }, getUserId: () => (store?.mode === "supabase" ? S.user?.id ?? null : S.user?.id ?? null) });
monitor.install(window);

async function loadData() {
  const me = { user_id: S.user.id };
  const [opps, plans, prof, docs, saved, subs, priv, claims] = await Promise.all([store.list("v2_opportunities"), store.list("v2_plans"), store.list("v2_business_profiles", me), store.list("v2_documents", me), store.list("v2_saved_opportunities", me), store.list("v2_subscriptions", me), store.list("v2_privacy_settings", me), store.list("v2_legacy_claims", me)]);
  Object.assign(S, { opps: opps.filter((o) => o.is_published !== false), plans, profile: prof[0]?.data || {}, docs, saved, sub: subs[0] || null, privacy: priv[0] || null, claims });
  if (S.user.is_admin) S.admin = await loadAdmin(store);
}
const ctx = { S, get store() { return store; }, toast, go, reload: async () => { await loadData(); render(); } };

function shell(body, route) {
  return `<div class="shell" id="shell"><aside class="side"><a class="brand" href="#/dashboard"><i>FN</i>FundedNote</a>
    ${NAV.map(([h, items]) => `<div class="nav-h">${h}</div>${items.map(([r, l]) => `<a class="nav ${r === route || (r === "documents" && route === "doc") ? "on" : ""}" href="#/${r}">${l}</a>`).join("")}`).join("")}
    ${S.user.is_admin ? `<div class="nav-h">Admin</div><a class="nav ${route === "admin" ? "on" : ""}" href="#/admin">Admin console</a>` : ""}
    <div class="foot"><b>${esc(S.user.email)}</b>${store.mode === "local" ? "Staging build · data stays in this browser" : ""}<br><button class="btn sm mt" data-act="signout">Sign out</button></div></aside>
    <div class="scrim" data-act="menu"></div>
    <div class="main"><div class="top"><a class="brand" style="padding:0" href="#/dashboard"><i>FN</i>FundedNote</a><button class="btn sm" data-act="menu" aria-label="Open menu">Menu</button></div><main class="content"><div class="notice ok" id="beta-note">${esc(CONFIG.BETA_NOTE)}</div>${body}</main></div></div>`;
}
function authScreen(err = "") {
  const local = auth.mode === "local";
  root.innerHTML = `<div class="auth"><div class="card"><a class="brand" style="color:var(--navy-900);padding:0 0 .8rem" href="/"><i>FN</i>FundedNote</a><h1>Sign in</h1>
    ${local ? `<div class="notice info">Staging build. No password is needed and everything you enter stays in this browser.</div>` : `<div class="notice ok">${esc(CONFIG.BETA_NOTE)}</div><p class="muted">Existing customers: use the same email as before.</p>`}
    ${err ? `<div class="notice bad">${esc(err)}</div>` : ""}
    <form data-form="signin"><div class="field"><label for="email">Email</label><input id="email" name="email" type="email" required autocomplete="email"></div>
    ${local ? `<label class="check"><input type="checkbox" name="admin">Open with admin console (staging only)</label><button class="btn primary" style="width:100%" type="submit">Continue</button>` : `<div class="field"><label for="password">Password</label><input id="password" name="password" type="password" required minlength="6" autocomplete="current-password"></div>
      <div class="row"><button class="btn primary grow" type="submit" name="mode" value="in">Sign in</button><button class="btn grow" type="submit" name="mode" value="up">Create account</button></div><button class="btn mt" style="width:100%" type="button" data-act="google">Continue with Google</button>`}</form>
    <p class="hint mt">By continuing you accept the draft <a href="/terms">terms</a> and <a href="/privacy">privacy policy</a>.</p></div></div>`;
}
function render() {
  if (!S.user) return authScreen();
  const [route = "dashboard", ...args] = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const fn = ROUTES[route] || dashboard;
  try { view = fn(ctx, ...args); } catch (e) { monitor.report(e.message, { route }); view = { html: `<div class="notice bad">This page could not be displayed. The error has been logged.</div>` }; }
  root.innerHTML = shell(view.html, ROUTES[route] ? route : "dashboard"); window.scrollTo(0, 0);
}
async function guard(fn, btn) {
  if (btn) btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message || "Something went wrong.", true); monitor.report(e.message, { route: location.hash }); }
  finally { if (btn?.isConnected) btn.disabled = false; }
}
async function start(user) { S.user = user; if (user) { if (auth.mode === "supabase") S.legacy = await loadLegacy(auth.db, user.id); await loadData(); } render(); }

root.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]"); if (!el) return; const act = el.dataset.act;
  if (act === "menu") return document.getElementById("shell").classList.toggle("open");
  if (act === "signout") return guard(async () => { await auth.signOut(); S.user = null; render(); });
  if (act === "google") return guard(() => auth.google());
  if (view?.on?.[act]) guard(() => view.on[act](el, e), el.tagName === "BUTTON" ? el : null);
});
root.addEventListener("submit", (e) => {
  const form = e.target.closest("form"); if (!form) return; e.preventDefault(); const name = form.dataset.form;
  if (name === "signin") { const fd = new FormData(form), mode = e.submitter?.value;
    return guard(async () => { const u = mode === "up" ? await auth.signUp({ email: fd.get("email"), password: fd.get("password") }) : await auth.signIn({ email: fd.get("email"), password: fd.get("password"), admin: fd.has("admin") }); if (!u) return authScreen("Check your email to confirm your account, then sign in."); await start(u); }, e.submitter); }
  if (view?.submit?.[name]) guard(() => view.submit[name](form), e.submitter);
});
root.addEventListener("input", (e) => { try { view?.input?.(e); } catch (err) { monitor.report(err.message, { route: location.hash }); } });
window.addEventListener("hashchange", () => { document.getElementById("shell")?.classList.remove("open"); render(); });

(async () => {
  try {
    if (CONFIG.MODE === "supabase") { auth = await supabaseAuth(); S.db = auth.db; store = createSupabaseStore(auth.db); }
    else { auth = localAuth(); store = createLocalStore(localStorage); }
    await start(await auth.current());
  } catch (e) { root.innerHTML = `<div class="auth"><div class="card"><h1>FundedNote could not start</h1><p class="muted">Please reload the page. If this continues, email ${esc(CONFIG.SUPABASE_URL ? "support@fundednote.in" : "")}.</p></div></div>`; console.error(e); }
})();
