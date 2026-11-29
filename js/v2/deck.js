import { generatePlan } from "./plan.js";
// Pitch deck = the same document model, one section per slide, rendered landscape.
export function generateDeck(p = {}, matches = []) {
  const plan = generatePlan(p, matches), sec = (i) => plan.sections[i];
  const first = (s) => [...s.paragraphs, ...s.bullets].filter(Boolean);
  const slide = (heading, lines) => ({ heading, paragraphs: [], bullets: lines.map((x) => String(x).length > 260 ? String(x).slice(0, 257) + "..." : String(x)).slice(0, 6) });
  const name = String(p.business_name || "").trim() || "Your business";
  const sections = [
    slide(name, [String(p.tagline || "").trim() || String(p.description || "").trim() || "[To complete: one-line description]"]),
    slide("Problem", first(sec(1))), slide("Solution", first(sec(2))), slide("Market and customers", first(sec(3))),
    slide("Business model", first(sec(4))), slide("Go-to-market", first(sec(5))),
    slide("Traction", [String(p.traction || "").trim() || "[To complete: users, revenue, pilots or other evidence of demand]", ...sec(7).bullets.slice(0, 2)]),
    slide("Team", first(sec(6))), slide("The ask and use of funds", first(sec(8))), slide("Milestones", first(sec(11))),
  ];
  return { title: `${name} - Pitch Deck`, subtitle: "Draft generated from your business profile", generator: "template", created_at: new Date().toISOString(), landscape: true, sections };
}
