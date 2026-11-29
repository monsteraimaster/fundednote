export const DEFAULT_PLANS = [
  { id: "free", name: "Free", price_inr: 0, period: "month", limits: { documents: 2, saved: 5, exports: true, deck: false }, is_active: true, sort: 0 },
  { id: "pro", name: "Pro", price_inr: 499, period: "month", limits: { documents: 25, saved: 100, exports: true, deck: true }, is_active: true, sort: 1 },
  { id: "business", name: "Business", price_inr: 1499, period: "month", limits: { documents: 200, saved: 1000, exports: true, deck: true }, is_active: true, sort: 2 },
];
export function activePlan(plans, subscription) {
  const list = (plans || []).filter((p) => p.is_active !== false);
  const sub = subscription && subscription.status === "active" ? list.find((p) => p.id === subscription.plan_id) : null;
  return sub || list.find((p) => p.id === "free") || list.slice().sort((a, b) => a.price_inr - b.price_inr)[0] || DEFAULT_PLANS[0];
}
export function can(plan, action, usage = {}) {
  const l = (plan && plan.limits) || {};
  switch (action) {
    case "create_document": return (usage.documents || 0) < (l.documents ?? 0) ? { ok: true } : { ok: false, reason: `Your ${plan.name} plan allows ${l.documents ?? 0} saved documents.` };
    case "save_opportunity": return (usage.saved || 0) < (l.saved ?? 0) ? { ok: true } : { ok: false, reason: `Your ${plan.name} plan allows ${l.saved ?? 0} saved opportunities.` };
    case "pitch_deck": return l.deck ? { ok: true } : { ok: false, reason: "Pitch decks are not included in your plan." };
    case "export": return l.exports ? { ok: true } : { ok: false, reason: "Exports are not included in your plan." };
    default: return { ok: false, reason: "Unknown action" };
  }
}
export function validatePlan(p) {
  const errs = [];
  if (!/^[a-z0-9_]{2,40}$/.test(p.id || "")) errs.push("id must be 2–40 chars: a–z, 0–9, _");
  if (!String(p.name || "").trim()) errs.push("name is required");
  if (!Number.isInteger(p.price_inr) || p.price_inr < 0 || p.price_inr > 1000000) errs.push("price must be a whole number of rupees");
  if (!["month", "year"].includes(p.period)) errs.push("period must be month or year");
  const l = p.limits || {};
  for (const k of ["documents", "saved"]) if (!Number.isInteger(l[k]) || l[k] < 0) errs.push(k + " limit must be a whole number");
  return errs;
}
// Mock checkout only. There is deliberately no gateway call anywhere in V2.
export function mockCheckout(userId, plan) {
  if (!userId || !plan) throw new Error("Missing user or plan");
  return { user_id: userId, plan_id: plan.id, status: "active", is_mock: true, started_at: new Date().toISOString(), updated_at: new Date().toISOString() };
}
