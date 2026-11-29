import { CONFIG } from "./config.js";
import { slugify } from "./util.js";
const KEY = "fn2:session";
/** Local staging auth: no password, nothing leaves the browser. */
export function localAuth(storage = globalThis.localStorage) {
  return {
    mode: "local", db: null,
    async current() { try { return JSON.parse(storage.getItem(KEY) || "null"); } catch { return null; } },
    async signIn({ email, admin }) {
      email = String(email || "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Enter a valid email address.");
      const u = { id: "local-" + slugify(email), email, is_admin: !!admin }; storage.setItem(KEY, JSON.stringify(u)); return u;
    },
    async signOut() { storage.removeItem(KEY); },
  };
}
export async function supabaseAuth() {
  const { createClient } = await import(CONFIG.SUPABASE_JS);
  const db = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);
  const toUser = async (session) => {
    if (!session?.user) return null;
    const { data } = await db.from("profiles").select("is_admin").eq("id", session.user.id).maybeSingle();
    return { id: session.user.id, email: session.user.email, is_admin: !!data?.is_admin };
  };
  return {
    mode: "supabase", db,
    async current() { return toUser((await db.auth.getSession()).data.session); },
    async signIn({ email, password }) { const { data, error } = await db.auth.signInWithPassword({ email, password }); if (error) throw new Error(error.message); return toUser(data.session); },
    async signUp({ email, password }) { const { data, error } = await db.auth.signUp({ email, password }); if (error) throw new Error(error.message); return data.session ? toUser(data.session) : null; },
    async google() { const { error } = await db.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + "/app" } }); if (error) throw new Error(error.message); },
    async signOut() { await db.auth.signOut(); },
  };
}
