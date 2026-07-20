// ============================================================
// FUNDED NOTE — get-site-config (public, verify_jwt OFF)
// Landing + trader panels: active challenges + feature flags
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const [{ data: levels, error: lErr }, { data: features, error: fErr }] = await Promise.all([
      admin.from("level_config")
        .select("*")
        .eq("is_active", true)
        .order("sort_order", { ascending: true })
        .order("level", { ascending: true }),
      admin.from("app_features").select("key, label, description, enabled, meta").order("key"),
    ]);

    // Fallback if is_active column missing / empty: return all levels
    let levelRows = levels || [];
    if (lErr) {
      console.warn("level_config active query:", lErr.message);
      const { data: all } = await admin.from("level_config").select("*").order("level");
      levelRows = all || [];
    }

    const featureMap: Record<string, boolean> = {};
    const featureList = (features || []).map((f: {
      key: string; label: string; description: string | null; enabled: boolean; meta: unknown;
    }) => {
      featureMap[f.key] = !!f.enabled;
      return f;
    });
    if (fErr) console.warn("app_features:", fErr.message);

    return json({
      ok: true,
      levels: levelRows,
      features: featureList,
      flags: featureMap,
      updated_at: new Date().toISOString(),
    });
  } catch (e) {
    console.error(e);
    return json({ error: "Server error" }, 500);
  }
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "public, max-age=30" },
  });
}
