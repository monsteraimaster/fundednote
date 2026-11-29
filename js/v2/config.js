// V2 runtime config. "local" mode keeps every record in this browser (isolated staging);
// "supabase" mode uses the production project and requires migration 20261129000000_v2_core.sql.
const host = globalThis.location?.hostname || "";
const PROD_HOSTS = ["fundednote.in", "www.fundednote.in"];
export const CONFIG = {
  MODE: PROD_HOSTS.includes(host) ? "supabase" : "local",
  SUPABASE_URL: "https://domljajbuqudirpwgdrb.supabase.co",
  SUPABASE_ANON_KEY: globalThis.FN?.SUPABASE_ANON_KEY || "",
  SUPABASE_JS: "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm",
  AI_FUNCTION: "v2-generate",
  SUPPORT_EMAIL: "support@fundednote.in",
  PAYMENTS: "mock",
  AI_ENABLED: false, // set true only after V2_AI_API_KEY is configured on the server
  BETA_NOTE: "Free public beta. Everything is free, no payment is collected, and features may change.", // real payments are intentionally not implemented
};
