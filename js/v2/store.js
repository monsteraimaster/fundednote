import { SEED_OPPORTUNITIES } from "./data/opportunities.js";
import { DEFAULT_PLANS } from "./plans.js";
import { uid } from "./util.js";
export const PK = { v2_payment_reconciliation: ["id"], v2_admin_access_log: ["id"], v2_profile_audit: ["id"], v2_opportunities: ["id"], v2_business_profiles: ["user_id"], v2_documents: ["id"], v2_saved_opportunities: ["user_id", "opportunity_id"], v2_privacy_settings: ["user_id"], v2_data_requests: ["id"], v2_plans: ["id"], v2_subscriptions: ["user_id"], v2_legacy_claims: ["id"], v2_error_log: ["id"] };
const matches = (row, m) => Object.entries(m || {}).every(([k, v]) => row[k] === v);
const table = (t) => { if (!PK[t]) throw new Error("Unknown table " + t); return t; };

/** Browser-local store used for isolated staging. Never talks to the network. */
export function createLocalStore(storage) {
  const key = (t) => "fn2:" + table(t);
  const read = (t) => { try { const v = JSON.parse(storage.getItem(key(t)) || "null"); return Array.isArray(v) ? v : null; } catch { return null; } };
  const write = (t, rows) => storage.setItem(key(t), JSON.stringify(rows));
  const load = (t) => { let r = read(t); if (!r) { r = t === "v2_opportunities" ? structuredClone(SEED_OPPORTUNITIES) : t === "v2_plans" ? structuredClone(DEFAULT_PLANS) : []; write(t, r); } return r; };
  return {
    mode: "local",
    async rpc() { throw new Error("Not available in the staging build."); },
    async list(t, match) { return load(t).filter((r) => matches(r, match)); },
    async upsert(t, row) {
      const rows = load(t), now = new Date().toISOString(), r = { ...row };
      if (PK[t].length === 1 && PK[t][0] === "id" && !r.id) r.id = uid();
      const i = rows.findIndex((x) => PK[t].every((k) => x[k] === r[k]));
      if (i >= 0) rows[i] = { ...rows[i], ...r, updated_at: now }; else rows.push({ created_at: now, updated_at: now, ...r });
      write(t, rows); return i >= 0 ? rows[i] : rows[rows.length - 1];
    },
    async insert(t, row) { return this.upsert(t, { ...row, id: uid() }); },
    async update(t, match, patch) { const rows = load(t), now = new Date().toISOString(); write(t, rows.map((r) => matches(r, match) ? { ...r, ...patch, updated_at: now } : r)); },
    async remove(t, match) { if (!match || !Object.keys(match).length) throw new Error("remove needs a filter"); const rows = load(t); write(t, rows.filter((r) => !matches(r, match))); },
  };
}
/** Supabase-backed store; access is enforced by row level security in the V2 migration. */
export function createSupabaseStore(db) {
  const check = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  return {
    mode: "supabase",
    async rpc(fn, args) { return check(await db.rpc(fn, args || {})); },
    async list(t, match) { let q = db.from(table(t)).select("*"); for (const [k, v] of Object.entries(match || {})) q = q.eq(k, v); return check(await q.limit(1000)) || []; },
    async upsert(t, row) { const r = { ...row }; delete r.created_at; delete r.updated_at; return check(await db.from(table(t)).upsert(r, { onConflict: PK[t].join(",") }).select().single()); },
    async insert(t, row) { check(await db.from(table(t)).insert(row)); },
    async update(t, match, patch) { if (!match || !Object.keys(match).length) throw new Error("update needs a filter"); let q = db.from(table(t)).update(patch); for (const [k, v] of Object.entries(match)) q = q.eq(k, v); check(await q); },
    async remove(t, match) { if (!match || !Object.keys(match).length) throw new Error("remove needs a filter"); let q = db.from(table(t)).delete(); for (const [k, v] of Object.entries(match)) q = q.eq(k, v); check(await q); },
  };
}
