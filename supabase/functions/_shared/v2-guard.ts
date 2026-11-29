// FundedNote V2: trading, paid challenges, deposits and market-data distribution are retired.
// Set LEGACY_TRADING_ENABLED=true only to roll back; default is disabled.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
export function v2Disabled(req: Request, feature: string): Response | null {
  if (Deno.env.get("LEGACY_TRADING_ENABLED") === "true") return null;
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  return new Response(
    JSON.stringify({ error: "feature_retired", feature, message: "This feature has been discontinued. Existing records are preserved." }),
    { status: 410, headers: { ...cors, "Content-Type": "application/json" } },
  );
}
