import { sanitizeDoc } from "./plan.js";
// AI generation goes through the `v2-generate` edge function, which holds the provider key.
// When it is not deployed/configured (or in local staging) callers fall back to the structured template.
export async function aiGenerate({ db, fnName, kind, profile, matches }) {
  if (!db) return { ok: false, reason: "AI generation is not available in local staging." };
  try {
    const { data, error } = await db.functions.invoke(fnName, { body: { kind, profile, matches: (matches || []).slice(0, 5).map((m) => ({ name: m.opp.name, provider: m.opp.provider, score: m.score, source_url: m.opp.source_url })) } });
    if (error) return { ok: false, reason: "AI service is not reachable." };
    if (data?.error) return { ok: false, reason: data.error === "ai_not_configured" ? "AI provider is not configured yet." : String(data.message || data.error).slice(0, 200) };
    return { ok: true, doc: sanitizeDoc({ ...data.doc, generator: "ai" }) };
  } catch (e) { return { ok: false, reason: "AI service error." }; }
}
