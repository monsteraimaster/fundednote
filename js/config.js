/** Shared Funded Note client config — single source of truth */
(function () {
  const prev = window.FN || {};
  const FN = {
    SUPABASE_URL: "https://domljajbuqudirpwgdrb.supabase.co",
    SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRvbWxqYWpidXF1ZGlycHdnZHJiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODM4NzgyNTcsImV4cCI6MjA5OTQ1NDI1N30.o04j_EQwHNvi4Y9ORX0Bxi9eix2lj24F5k9DwHzaNLQ",
    LOT_SIZE: 65,
    TICK_SIZE: 0.05,
    MAX_LOTS: { 1: 2, 2: 3, 3: 5 },
    SPLIT: { 1: 70, 2: 75, 3: 80 },
    MIN_PAYOUT: 500,
    /** @deprecated — payouts are Monday-only (IST); kept for old UI refs */
    CYCLE_DAYS: 0,
    PAYOUT_MONDAY_ONLY: true,
    PAYOUT_SLA_HOURS: 24,
    /** Active challenge levels from CMS (admin) */
    LEVELS: {},
    /** Feature flags from CMS */
    FLAGS: {},
    _siteConfigLoaded: false,
    /** Bootstrap admins — lowercase. DB is_admin=true bhi chalega. */
    ADMIN_EMAILS: ["jaidcrack3@gmail.com", "jaidulrk4rapper@gmail.com"],
    isAdminEmail(email) {
      const e = String(email || "").trim().toLowerCase();
      return !!e && (this.ADMIN_EMAILS || []).map(x => String(x).toLowerCase()).includes(e);
    },
    inr(n) {
      return "₹" + Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 });
    },
    flag(key, fallback = true) {
      if (this.FLAGS && Object.prototype.hasOwnProperty.call(this.FLAGS, key)) {
        return !!this.FLAGS[key];
      }
      return fallback;
    },
    client() {
      if (!this._db) {
        if (typeof supabase === "undefined") throw new Error("Supabase SDK not loaded");
        this._db = supabase.createClient(this.SUPABASE_URL, this.SUPABASE_ANON_KEY, {
          auth: {
            detectSessionInUrl: true,
            persistSession: true,
            flowType: "pkce",
          },
        });
      }
      return this._db;
    },
    /** Load challenges + feature flags (admin CMS → landing/trader) */
    async loadSiteConfig() {
      try {
        const res = await fetch(this.SUPABASE_URL + "/functions/v1/get-site-config", {
          method: "GET",
          headers: { apikey: this.SUPABASE_ANON_KEY },
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "config load failed");
        this.applySiteConfig(data);
        this._siteConfigLoaded = true;
        return data;
      } catch (e) {
        console.warn("FN.loadSiteConfig", e);
        return null;
      }
    },
    applySiteConfig(data) {
      const levels = data?.levels || [];
      const LEVELS = {};
      const MAX_LOTS = {};
      const SPLIT = {};
      levels.forEach((row) => {
        const lv = Number(row.level);
        if (!Number.isFinite(lv)) return;
        LEVELS[lv] = {
          level: lv,
          title: row.title || ("Level " + lv),
          blurb: row.blurb || "",
          size: this.inr(row.account_size),
          fee: this.inr(row.fee),
          account_size: Number(row.account_size),
          fee_num: Number(row.fee),
          max_lots: Number(row.max_lots),
          profit_split_pct: Number(row.profit_split_pct),
          profit_target_pct: Number(row.profit_target_pct ?? 8),
          daily_loss_pct: Number(row.daily_loss_pct ?? 4),
          max_drawdown_pct: Number(row.max_drawdown_pct ?? 8),
          challenge_days: Number(row.challenge_days ?? 5),
          lot_size: Number(row.lot_size ?? 65),
          sort_order: Number(row.sort_order ?? lv),
          raw: row,
        };
        MAX_LOTS[lv] = Number(row.max_lots);
        SPLIT[lv] = Number(row.profit_split_pct);
      });
      if (Object.keys(LEVELS).length) {
        this.LEVELS = LEVELS;
        this.MAX_LOTS = MAX_LOTS;
        this.SPLIT = SPLIT;
        const first = levels[0];
        if (first?.lot_size) this.LOT_SIZE = Number(first.lot_size);
      }
      this.FLAGS = data?.flags || {};
      (data?.features || []).forEach((f) => {
        this.FLAGS[f.key] = !!f.enabled;
      });
    },
    /** Google OAuth only — redirectTo must be allowlisted in Supabase Auth URL config */
    async signInWithGoogle(redirectTo) {
      if (!this.flag("google_login_enabled", true)) {
        throw new Error("Google login temporarily disabled");
      }
      const db = this.client();
      const redirect = redirectTo || (window.location.origin + "/dashboard");
      const { data, error } = await db.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: redirect,
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) throw error;
      return data;
    },
  };
  // Keep existing client instance if already created
  if (prev._db) FN._db = prev._db;
  window.FN = FN;
})();
