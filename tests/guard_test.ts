// Run: deno test --allow-env tests/guard_test.ts
import { v2Disabled } from "../supabase/functions/_shared/v2-guard.ts";
const eq = (a: unknown, b: unknown) => { if (a !== b) throw new Error(`${a} !== ${b}`); };
Deno.test("retired features answer 410 by default", async () => {
  Deno.env.delete("LEGACY_TRADING_ENABLED");
  const r = v2Disabled(new Request("http://x", { method: "POST" }), "place-order")!;
  eq(r.status, 410); eq((await r.json()).error, "feature_retired");
  eq(v2Disabled(new Request("http://x", { method: "OPTIONS" }), "x")!.status, 200);
});
Deno.test("only the explicit rollback flag re-enables", () => {
  Deno.env.set("LEGACY_TRADING_ENABLED", "1"); eq(v2Disabled(new Request("http://x"), "x")!.status, 410);
  Deno.env.set("LEGACY_TRADING_ENABLED", "true"); eq(v2Disabled(new Request("http://x"), "x"), null);
  Deno.env.delete("LEGACY_TRADING_ENABLED");
});
Deno.test("every trading, payment and market-data function calls the guard first", () => {
  for (const f of ["place-order", "create-order", "create-affiliate-order", "submit-utr", "get-candles", "get-chain", "dhan-renew-token", "verify-payment", "razorpay-webhook", "payu-webhook", "check-payment-status", "close-position", "update-position", "request-payout", "admin-action", "cron-daily", "cron-monitor", "get-positions", "notify-trader"]) {
    const src = Deno.readTextFileSync(new URL(`../supabase/functions/${f}/index.ts`, import.meta.url));
    const i = src.indexOf("Deno.serve("), body = src.slice(i, i + 200);
    if (!/Deno\.serve\(async \(req\) => \{\s*const __off = v2Disabled\(req, "[\w-]+"\); if \(__off\) return __off;/.test(body)) throw new Error(f + " is not guarded");
  }
});
