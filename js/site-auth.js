/** Light auth for marketing subpages — Login ↔ Dashboard */
(function () {
  async function run() {
    if (typeof FN === "undefined") return;
    try {
      const db = FN.client();
      const apply = (session) => {
        const login = document.getElementById("navLogin");
        const primary = document.getElementById("navPrimary");
        const mobDash = document.getElementById("mobDash");
        const footLogin = document.getElementById("footLogin");
        if (!login || !primary) return;
        if (session?.user) {
          login.style.display = "none";
          primary.textContent = "Dashboard";
          primary.href = "/dashboard";
          if (mobDash) mobDash.style.display = "";
          if (footLogin) footLogin.textContent = "Dashboard";
        } else {
          login.style.display = "";
          primary.textContent = "Get Funded";
          primary.href = "/#levels"; // pricing on landing
          if (mobDash) mobDash.style.display = "none";
          if (footLogin) footLogin.textContent = "Trader Login";
        }
      };
      const { data: { session } } = await db.auth.getSession();
      apply(session);
      db.auth.onAuthStateChange((_e, s) => apply(s));
    } catch (_) {}
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
  else run();
})();
