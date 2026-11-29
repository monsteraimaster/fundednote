import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scoreOpportunity, matchOpportunities, profileCompleteness } from "../js/v2/match.js";
import { SEED_OPPORTUNITIES } from "../js/v2/data/opportunities.js";
import * as calc from "../js/v2/calc.js";
import { DEFAULT_PLANS, activePlan, can, validatePlan, mockCheckout } from "../js/v2/plans.js";
import { generatePlan, countTodos, planInputsMissing, sanitizeDoc } from "../js/v2/plan.js";
import { generateDeck } from "../js/v2/deck.js";
import { TEMPLATES, fillTemplate } from "../js/v2/templates.js";
import { crc32, zip } from "../js/v2/export-zip.js";
import { buildDocx, docxDocumentXml } from "../js/v2/export-docx.js";
import { buildPdf, wrap, toLatin, textWidth } from "../js/v2/export-pdf.js";
import { createLocalStore } from "../js/v2/store.js";
import { createMonitor } from "../js/v2/monitor.js";
import { esc, safeUrl, slugify, inrShort } from "../js/v2/util.js";

const memStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const profile = { business_name: "Asha Foods", stage: "idea", sector: "agri", state: "Assam", entity: "proprietorship", founder_tags: ["women"], funding_needed: 1500000, description: "Packaged millet snacks.", problem: "P", solution: "S", customers: "C", revenue_model: "R" };

test("seed directory: unique slugs, https sources, nothing pre-verified", () => {
  assert.ok(SEED_OPPORTUNITIES.length >= 10);
  assert.equal(new Set(SEED_OPPORTUNITIES.map((o) => o.slug)).size, SEED_OPPORTUNITIES.length);
  for (const o of SEED_OPPORTUNITIES) { assert.match(o.source_url, /^https:\/\//); assert.equal(o.verification_status, "unverified"); assert.equal(o.verified_at, null); }
});
test("matching: woman founder at idea stage ranks Stand-Up India above DPIIT-only schemes", () => {
  const m = matchOpportunities(profile, SEED_OPPORTUNITIES);
  const su = m.find((x) => x.opp.slug === "stand-up-india"), cg = m.find((x) => x.opp.slug === "cgss-startups");
  assert.equal(su.score, 100); assert.equal(su.blocked, false);
  assert.ok(cg.blocked && cg.score <= 45);
  assert.ok(m.indexOf(su) < m.indexOf(cg));
  for (let i = 1; i < m.length; i++) assert.ok(m[i - 1].score >= m[i].score);
});
test("matching: amount outside range and unpublished entries", () => {
  const svan = SEED_OPPORTUNITIES.find((o) => o.slug === "pm-svanidhi");
  const r = scoreOpportunity({ stage: "established", sector: "retail", founder_tags: ["street_vendor"], funding_needed: 500000 }, svan);
  assert.ok(r.score < 100 && r.gaps.some((g) => /above/.test(g)));
  assert.equal(matchOpportunities(profile, [{ ...svan, is_published: false }]).length, 0);
  assert.equal(scoreOpportunity({}, {}).score, 100);
});
test("profile completeness", () => { assert.equal(profileCompleteness({}), 0); assert.equal(profileCompleteness(profile), 100); });

test("calculators", () => {
  assert.deepEqual(calc.emi({ principal: 100000, annualRatePct: 12, months: 12 }), { emi: 8884.88, totalPayment: 106618.55, totalInterest: 6618.55 });
  assert.equal(calc.emi({ principal: 120000, annualRatePct: 0, months: 12 }).emi, 10000);
  assert.equal(calc.emi({ principal: 0, annualRatePct: 10, months: 12 }), null);
  assert.deepEqual(calc.breakEven({ fixedCosts: 50000, pricePerUnit: 100, variableCostPerUnit: 60 }), { reachable: true, contributionMargin: 40, units: 1250, revenue: 125000 });
  assert.equal(calc.breakEven({ fixedCosts: 1, pricePerUnit: 10, variableCostPerUnit: 10 }).reachable, false);
  assert.deepEqual(calc.runway({ cash: 600000, monthlyRevenue: 50000, monthlyExpenses: 150000 }), { netBurn: 100000, months: 6, profitable: false });
  assert.equal(calc.runway({ cash: 1, monthlyRevenue: 5, monthlyExpenses: 2 }).months, Infinity);
  assert.deepEqual(calc.unitEconomics({ cac: 1000, avgMonthlyRevenuePerCustomer: 500, grossMarginPct: 60, monthlyChurnPct: 5 }), { ltv: 6000, ltvToCac: 6, paybackMonths: 3.33, avgLifetimeMonths: 20 });
  assert.equal(calc.unitEconomics({ cac: 1, avgMonthlyRevenuePerCustomer: 1, grossMarginPct: 1, monthlyChurnPct: 0 }), null);
  assert.deepEqual(calc.pricing({ cost: 80, marginPct: 20 }), { price: 100, profit: 20, markupPct: 25 });
  assert.equal(calc.pricing({ cost: 80, marginPct: 100 }), null);
});

test("plans: entitlements, validation, mock-only checkout", () => {
  const free = activePlan(DEFAULT_PLANS, null), pro = activePlan(DEFAULT_PLANS, { plan_id: "pro", status: "active" });
  assert.equal(free.id, "free"); assert.equal(pro.id, "pro");
  assert.equal(activePlan(DEFAULT_PLANS, { plan_id: "pro", status: "cancelled" }).id, "free");
  assert.equal(can(free, "create_document", { documents: 2 }).ok, false);
  assert.equal(can(free, "create_document", { documents: 1 }).ok, true);
  assert.equal(can(free, "pitch_deck").ok, false); assert.equal(can(pro, "pitch_deck").ok, true);
  assert.deepEqual(validatePlan(DEFAULT_PLANS[1]), []);
  assert.ok(validatePlan({ id: "X!", name: "", price_inr: -1, period: "day", limits: {} }).length >= 5);
  const sub = mockCheckout("u1", pro); assert.equal(sub.is_mock, true); assert.equal(sub.plan_id, "pro");
  assert.throws(() => mockCheckout(null, pro));
});

test("business plan: uses only entered facts and marks gaps", () => {
  const m = matchOpportunities(profile, SEED_OPPORTUNITIES);
  const doc = generatePlan(profile, m);
  assert.equal(doc.sections.length, 12); assert.equal(doc.generator, "template");
  assert.match(doc.sections[0].paragraphs[0], /Asha Foods/); assert.match(doc.sections[0].paragraphs[1], /Rs 15,00,000/);
  assert.ok(doc.sections[9].bullets.some((b) => /Stand-Up India/.test(b)));
  assert.ok(countTodos(doc) > 0);
  assert.ok(countTodos(generatePlan({})) > countTodos(doc));
  assert.equal(planInputsMissing(profile).length, 0); assert.equal(planInputsMissing({}).length, 6);
});
test("pitch deck: ten slides, landscape, bounded bullets", () => {
  const d = generateDeck(profile, []);
  assert.equal(d.sections.length, 10); assert.equal(d.landscape, true);
  for (const s of d.sections) { assert.ok(s.bullets.length >= 1 && s.bullets.length <= 6); for (const b of s.bullets) assert.ok(b.length <= 260); }
});
test("sanitizeDoc rejects bad shapes and clamps sizes", () => {
  assert.throws(() => sanitizeDoc({})); assert.throws(() => sanitizeDoc(null));
  const d = sanitizeDoc({ title: "x".repeat(999), generator: "evil", sections: Array.from({ length: 99 }, () => ({ heading: "h\u0001", paragraphs: "no", bullets: ["b"] })) });
  assert.equal(d.title.length, 200); assert.equal(d.generator, "template"); assert.equal(d.sections.length, 40);
  assert.equal(d.sections[0].heading, "h"); assert.deepEqual(d.sections[0].paragraphs, []);
});
test("templates fill and report missing fields", () => {
  assert.ok(TEMPLATES.length >= 5);
  for (const t of TEMPLATES) { const used = new Set(JSON.stringify(t.sections).match(/\{\{(\w+)\}\}/g).map((x) => x.slice(2, -2))); for (const k of used) assert.ok(t.fields.some((f) => f.key === k), `${t.id}:${k}`); }
  const { doc, missing } = fillTemplate(TEMPLATES[0], { party_a: "A Ltd", party_b: "B Ltd" });
  assert.match(doc.sections[0].paragraphs[0], /A Ltd and B Ltd/); assert.ok(missing.includes("purpose")); assert.match(JSON.stringify(doc), /________/);
});

test("zip + docx: valid archive that unzip and python can read", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const doc = generatePlan(profile, []); const bytes = buildDocx({ ...doc, title: "A & B <plan>" });
  assert.equal(bytes[0], 0x50); assert.equal(bytes[1], 0x4b);
  assert.match(docxDocumentXml({ title: "A & B <x>", sections: [] }), /A &amp; B &lt;x&gt;/);
  const f = join(mkdtempSync(join(tmpdir(), "fn2-")), "t.docx"); writeFileSync(f, bytes);
  const out = execFileSync("python3", ["-c", "import zipfile,sys,xml.dom.minidom as m\nz=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None\nm.parseString(z.read('word/document.xml'));m.parseString(z.read('[Content_Types].xml'))\nprint(','.join(z.namelist()))", f]).toString().trim();
  assert.equal(out, "[Content_Types].xml,_rels/.rels,word/document.xml");
  assert.equal(zip([]).length, 22);
});
test("pdf: structure, xref offsets, wrapping, latin fallback", () => {
  assert.equal(toLatin("₹5 – “ok” …"), 'Rs 5 - "ok" ...');
  for (const l of wrap("word ".repeat(200) + "x".repeat(400), 11, 300)) assert.ok(textWidth(l, 11) <= 300);
  const { bytes, pageCount } = buildPdf(generatePlan(profile, matchOpportunities(profile, SEED_OPPORTUNITIES)));
  const s = Buffer.from(bytes).toString("latin1");
  assert.ok(s.startsWith("%PDF-1.4")); assert.ok(s.trimEnd().endsWith("%%EOF")); assert.ok(pageCount >= 2);
  const xref = Number(s.match(/startxref\n(\d+)/)[1]); assert.equal(s.slice(xref, xref + 4), "xref");
  const offs = [...s.slice(xref).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
  offs.forEach((o, i) => assert.ok(s.startsWith(`${i + 1} 0 obj`, o), "object " + (i + 1)));
  assert.equal((s.match(/\/Type \/Page /g) || []).length, pageCount);
  assert.equal(buildPdf(generateDeck(profile, [])).pageCount, 11);
});

test("local store: seed, upsert by key, scoped remove", async () => {
  const st = createLocalStore(memStorage());
  assert.equal((await st.list("v2_opportunities")).length, SEED_OPPORTUNITIES.length);
  assert.equal((await st.list("v2_plans")).length, 3);
  await st.upsert("v2_business_profiles", { user_id: "u1", data: { a: 1 } }); await st.upsert("v2_business_profiles", { user_id: "u1", data: { a: 2 } });
  await st.upsert("v2_business_profiles", { user_id: "u2", data: {} });
  assert.deepEqual((await st.list("v2_business_profiles", { user_id: "u1" })).map((r) => r.data), [{ a: 2 }]);
  const d = await st.upsert("v2_documents", { user_id: "u1", kind: "plan", title: "t", content: {} }); assert.ok(d.id);
  await st.remove("v2_documents", { id: d.id, user_id: "u2" }); assert.equal((await st.list("v2_documents")).length, 1);
  await st.remove("v2_documents", { id: d.id, user_id: "u1" }); assert.equal((await st.list("v2_documents")).length, 0);
  await assert.rejects(st.remove("v2_documents", {})); await assert.rejects(st.list("accounts"));
});
test("monitor: dedupes and rate-limits", async () => {
  const st = createLocalStore(memStorage()), mon = createMonitor({ store: st, max: 3, location: { pathname: "/app", hash: "#/x" } });
  assert.equal(await mon.report("boom"), true); assert.equal(await mon.report("boom"), false);
  for (let i = 0; i < 10; i++) await mon.report("e" + i);
  const rows = await st.list("v2_error_log"); assert.equal(rows.length, 3); assert.equal(rows[0].url, "/app#/x");
});
test("util: escaping and url safety", () => {
  assert.equal(esc(`<img src=x onerror="a('b')">`), "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;");
  assert.equal(safeUrl("javascript:alert(1)"), "#"); assert.equal(safeUrl("http://x.com"), "#"); assert.equal(safeUrl('https://x.com/"><b>'), "#");
  assert.equal(safeUrl("https://www.mudra.org.in/"), "https://www.mudra.org.in/");
  assert.equal(slugify("  PM Mudra — Yojana! "), "pm-mudra-yojana"); assert.equal(inrShort(5000000), "₹50 lakh");
});
