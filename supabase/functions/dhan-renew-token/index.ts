import { v2Disabled } from "../_shared/v2-guard.ts";
// ============================================================
// FUNDED NOTE — dhan-renew-token
// Har ~12h: Dhan RenewToken → app_config update
// verify_jwt OFF · x-cron-secret required
// ============================================================

import { createClient } from "npm:@supabase/supabase-js@2";

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "dhan-renew-token"); if (__off) return __off;
  try {
    const secret = req.headers.get("x-cron-secret");
    if (secret !== Deno.env.get("CRON_SECRET")) {
      return new Response("unauthorized", { status: 401 });
    }

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: rows } = await admin.from("app_config")
      .select("key, value")
      .in("key", ["dhan_access_token", "dhan_client_id"]);

    const map = Object.fromEntries((rows ?? []).map((r: { key: string; value: string }) => [r.key, r.value]));
    const currentToken =
      map.dhan_access_token ||
      Deno.env.get("DHAN_ACCESS_TOKEN") ||
      "";
    const clientId =
      map.dhan_client_id ||
      Deno.env.get("DHAN_CLIENT_ID") ||
      "1107302614";

    if (!currentToken) {
      return new Response(JSON.stringify({ error: "no token to renew" }), { status: 500 });
    }

    const res = await fetch("https://api.dhan.co/v2/RenewToken", {
      method: "GET",
      headers: {
        Accept: "application/json",
        "access-token": currentToken,
        dhanClientId: clientId,
      },
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }

    if (!res.ok) {
      console.error("Dhan RenewToken fail:", res.status, data);
      return new Response(JSON.stringify({
        error: "renew failed",
        status: res.status,
        detail: data,
        hint: "Token already expired? Manual generate from web.dhan.co phir app_config / secret update karo.",
      }), { status: 502 });
    }

    const newToken = String(
      data.accessToken || data.access_token || data.token || "",
    );
    if (!newToken) {
      console.error("RenewToken response missing token:", data);
      return new Response(JSON.stringify({ error: "no accessToken in response", detail: data }), {
        status: 502,
      });
    }

    await admin.from("app_config").upsert({
      key: "dhan_access_token",
      value: newToken,
      updated_at: new Date().toISOString(),
    });
    await admin.from("app_config").upsert({
      key: "dhan_client_id",
      value: clientId,
      updated_at: new Date().toISOString(),
    });

    // Best-effort: keep env secret in sync if Management API token present (optional)
    // Most deploys rely on app_config only.

    return new Response(JSON.stringify({
      ok: true,
      renewed: true,
      expiryTime: data.expiryTime || data.expiry_time || null,
      token_preview: newToken.slice(0, 16) + "…",
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error(e);
    return new Response("error: " + (e as Error).message, { status: 500 });
  }
});
