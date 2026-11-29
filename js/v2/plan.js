// Document model shared by plans, decks and templates:
// { title, subtitle, generator: "template"|"ai", created_at, sections: [{ heading, paragraphs: [], bullets: [] }] }
import { STAGES, SECTORS, ENTITIES, label } from "./data/options.js";
const t = (v, fallback) => { const s = String(v ?? "").trim(); return s || fallback; };
const TODO = (what) => `[To complete: ${what}]`;
const money = (n) => { n = Number(n); return Number.isFinite(n) && n > 0 ? "Rs " + Math.round(n).toLocaleString("en-IN") : null; };

export function planInputsMissing(p = {}) {
  return [["business_name", "Business name"], ["description", "What the business does"], ["problem", "Problem"], ["solution", "Solution"], ["customers", "Target customers"], ["revenue_model", "Revenue model"]]
    .filter(([k]) => !String(p[k] ?? "").trim()).map(([, l]) => l);
}

export function generatePlan(p = {}, matches = []) {
  const name = t(p.business_name, "Your business");
  const stage = label(STAGES, p.stage), sector = label(SECTORS, p.sector), entity = label(ENTITIES, p.entity);
  const ask = money(p.funding_needed), rev = money(p.monthly_revenue), exp = money(p.monthly_expenses);
  const top = (matches || []).filter((m) => m.score >= 60).slice(0, 5);
  const sections = [
    { heading: "1. Executive summary", paragraphs: [
        `${name} is a ${p.sector ? sector.toLowerCase() : "business"} venture${p.state ? " based in " + p.state : ""}, currently at the ${p.stage ? stage.toLowerCase() : "early"} stage. ${t(p.description, TODO("one or two sentences on what the business does"))}`,
        ask ? `The business is seeking ${ask} to reach its next milestone.` : TODO("how much funding is needed and what it unlocks")], bullets: [] },
    { heading: "2. Problem", paragraphs: [t(p.problem, TODO("the customer problem, who has it and how they cope today"))], bullets: [] },
    { heading: "3. Solution", paragraphs: [t(p.solution, TODO("the product or service and why it solves the problem better"))], bullets: [] },
    { heading: "4. Target customers and market", paragraphs: [t(p.customers, TODO("who buys, how many of them exist, and where they are"))],
      bullets: ["Market size: " + TODO("cite a source for the number of potential customers and their annual spend"), "Competitors: " + t(p.competitors, TODO("direct and indirect competitors and how you differ"))] },
    { heading: "5. Business model", paragraphs: [t(p.revenue_model, TODO("how the business earns money, pricing and payment terms"))], bullets: [] },
    { heading: "6. Go-to-market", paragraphs: [t(p.marketing, TODO("the channels you will use to reach the first 100 customers and the cost of each"))], bullets: [] },
    { heading: "7. Operations and team", paragraphs: [`Legal form: ${p.entity ? entity : TODO("legal structure")}. Team size: ${t(p.team_size, TODO("team size"))}.`, t(p.team, TODO("founders, their roles and relevant experience"))], bullets: [] },
    { heading: "8. Financial snapshot", paragraphs: ["Figures below are the numbers you entered. They are not audited or validated."],
      bullets: ["Monthly revenue: " + (rev || TODO("current monthly revenue")), "Monthly expenses: " + (exp || TODO("current monthly expenses")),
        rev && exp ? "Monthly net: Rs " + Math.round(Number(p.monthly_revenue) - Number(p.monthly_expenses)).toLocaleString("en-IN") : "Monthly net: " + TODO("revenue minus expenses"),
        "12-month projection: " + TODO("month-by-month revenue, costs and cash balance")] },
    { heading: "9. Funding requirement and use of funds", paragraphs: [ask ? `Amount required: ${ask}.` : TODO("amount required")],
      bullets: [t(p.use_of_funds, TODO("split of funds across product, hiring, marketing, equipment and working capital"))] },
    { heading: "10. Funding options to explore", paragraphs: [top.length ? "These directory entries scored 60% or higher against your profile. Confirm current terms on each official source before applying." : "No directory entry scored 60% or higher against your profile yet. Complete your profile to improve matching."],
      bullets: top.map((m) => `${m.opp.name} (${m.opp.provider}) - match ${m.score}% - ${m.opp.source_url}`) },
    { heading: "11. Risks and mitigation", paragraphs: [t(p.risks, TODO("top three risks (market, execution, financial) and what you will do about each"))], bullets: [] },
    { heading: "12. Milestones", paragraphs: [], bullets: [t(p.milestones, TODO("3 to 5 dated milestones for the next 12 months"))] },
  ];
  return { title: `${name} - Business Plan`, subtitle: "Draft generated from your business profile", generator: "template", created_at: new Date().toISOString(), sections };
}
export function countTodos(doc) {
  return (doc.sections || []).reduce((n, s) => n + [...(s.paragraphs || []), ...(s.bullets || [])].filter((x) => String(x).includes("[To complete:")).length, 0);
}
/** Validate and clamp a document coming from the AI endpoint or from storage. */
export function sanitizeDoc(d) {
  if (!d || typeof d !== "object" || !Array.isArray(d.sections)) throw new Error("Invalid document");
  const s = (v, n) => String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").slice(0, n);
  return { title: s(d.title, 200) || "Untitled", subtitle: s(d.subtitle, 300), generator: d.generator === "ai" ? "ai" : "template", created_at: s(d.created_at, 40) || new Date().toISOString(), landscape: !!d.landscape,
    sections: d.sections.slice(0, 40).map((x) => ({ heading: s(x?.heading, 200), paragraphs: (Array.isArray(x?.paragraphs) ? x.paragraphs : []).slice(0, 30).map((y) => s(y, 4000)), bullets: (Array.isArray(x?.bullets) ? x.bullets : []).slice(0, 30).map((y) => s(y, 1000)) })) };
}
