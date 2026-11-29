// Pure matching logic: scores how well an opportunity fits a business profile.
const has = (a, v) => Array.isArray(a) && a.includes(v);
export function scoreOpportunity(profile = {}, opp = {}) {
  const reasons = [], gaps = [];
  let pts = 0, max = 0;
  const add = (weight, ok, yes, no) => { max += weight; if (ok) { pts += weight; yes && reasons.push(yes); } else no && gaps.push(no); };
  const open = (a) => !a || a.length === 0;

  add(30, open(opp.stages) || has(opp.stages, profile.stage), "Open to your business stage", "Aimed at a different business stage");
  add(25, open(opp.sectors) || has(opp.sectors, profile.sector), open(opp.sectors) ? "Open to all sectors" : "Covers your sector", "Your sector is not listed");
  add(10, open(opp.states) || has(opp.states, profile.state), open(opp.states) ? "Available nationally" : "Available in your state", "Not listed for your state");

  const need = opp.founder_tags || [], mine = profile.founder_tags || [];
  if (need.length) {
    const hit = need.filter((t) => mine.includes(t));
    add(25, hit.length > 0, "You meet a founder/registration condition", "Needs a condition you have not ticked (" + need.join(", ").replace(/_/g, " ") + ")");
  } else add(25, true, null);

  const ask = Number(profile.funding_needed) || 0;
  if (ask > 0 && (opp.amount_max || opp.amount_min)) {
    const okMax = !opp.amount_max || ask <= opp.amount_max, okMin = !opp.amount_min || ask >= opp.amount_min;
    add(10, okMax && okMin, "Your funding need fits the stated range", okMax ? "Your need is below the stated minimum" : "Your need is above the stated maximum");
  }
  const score = max ? Math.round((pts / max) * 100) : 0;
  const blocked = need.length > 0 && !need.some((t) => mine.includes(t));
  return { score: blocked ? Math.min(score, 45) : score, reasons, gaps, blocked };
}
export function matchOpportunities(profile, opps, { minScore = 0 } = {}) {
  return (opps || []).filter((o) => o.is_published !== false)
    .map((o) => ({ opp: o, ...scoreOpportunity(profile, o) }))
    .filter((m) => m.score >= minScore)
    .sort((a, b) => b.score - a.score || a.opp.name.localeCompare(b.opp.name));
}
export function profileCompleteness(p = {}) {
  const keys = ["business_name", "stage", "sector", "state", "entity", "description", "problem", "solution", "customers", "revenue_model", "funding_needed"];
  const done = keys.filter((k) => String(p[k] ?? "").trim() !== "").length;
  return Math.round((done / keys.length) * 100);
}
