/** Show trader-nav "Affiliate" only when partner is admin-activated (status=active). */
(function () {
  function ensureLink() {
    let el = document.getElementById("navAffiliate");
    if (el) return el;
    const links = document.querySelector(".app-nav .nav-links");
    if (!links) return null;
    el = document.createElement("a");
    el.className = "nav-btn";
    el.id = "navAffiliate";
    el.href = "/affiliate";
    el.textContent = "Affiliate";
    el.style.display = "none";
    links.appendChild(el);
    return el;
  }

  async function apply(userId) {
    const el = ensureLink();
    if (!el) return;
    el.style.display = "none";
    if (!userId || typeof FN === "undefined") return;
    try {
      const db = FN.client();
      const { data } = await db
        .from("affiliates")
        .select("status")
        .eq("user_id", userId)
        .maybeSingle();
      if (data?.status === "active") {
        el.style.display = "";
        if (location.pathname.replace(/\/$/, "") === "/affiliate") el.classList.add("on");
      }
    } catch (_) {}
  }

  async function run() {
    if (typeof FN === "undefined") return;
    const el = ensureLink();
    if (el) el.style.display = "none";
    try {
      const db = FN.client();
      const { data: { session } } = await db.auth.getSession();
      await apply(session?.user?.id);
      db.auth.onAuthStateChange((_e, s) => { apply(s?.user?.id); });
    } catch (_) {}
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
  else run();
})();
