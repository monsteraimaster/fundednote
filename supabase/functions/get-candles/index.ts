import { v2Disabled } from "../_shared/v2-guard.ts";
/**
 * get-candles — DhanHQ intraday OHLC proxy for terminal charts.
 * Secrets: DHAN_ACCESS_TOKEN (required), DHAN_CLIENT_ID (optional)
 *
 * Body:
 *  { kind?: "index"|"option", interval?: 1|5|15|25|60,
 *    securityId?: string, strike?: number, type?: "CE"|"PE", expiry?: string,
 *    days?: number }
 */
import {
  corsHeaders,
  daysAgoIst,
  fetchExpiryList,
  fetchIntraday,
  fetchOptionChain,
  istStamp,
  json,
  NIFTY,
} from "../_shared/dhan.ts";

const ALLOWED = new Set([1, 5, 15, 25, 60]);

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "get-candles"); if (__off) return __off;
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(req) });
  }
  try {
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const kindRaw = String(body.kind || "index").toLowerCase();
    const kind = kindRaw === "option" ? "option" : "index";
    let interval = Number(body.interval) || 5;
    if (!ALLOWED.has(interval)) interval = 5;
    const days = Math.min(30, Math.max(1, Number(body.days) || (interval >= 60 ? 12 : 5)));

    const fromDate = `${daysAgoIst(days)} 09:15:00`;
    const toDate = istStamp();

    let securityId = body.securityId ? String(body.securityId) : "";
    let exchangeSegment = NIFTY.exchangeSegment;
    let instrument = NIFTY.instrument;
    let label = "NIFTY 50";
    let meta: Record<string, string> = {};

    if (kind === "option") {
      exchangeSegment = "NSE_FNO";
      instrument = "OPTIDX";
      if (!securityId) {
        securityId = await resolveOptionSid(body.strike, body.type, body.expiry);
      }
      if (!securityId) {
        return json(req, { error: "option securityId / strike+type resolve fail" }, 400);
      }
      label = `NIFTY ${body.strike || ""} ${body.type || ""}`.trim();
    } else {
      securityId = securityId || NIFTY.securityId;
    }

    const candles = await fetchIntraday({
      securityId,
      exchangeSegment,
      instrument,
      interval,
      fromDate,
      toDate,
      oi: kind === "option",
    });

    return json(req, {
      source: "dhan",
      kind,
      securityId,
      interval,
      label,
      fromDate,
      toDate,
      candles,
      count: candles.length,
      ...meta,
    });
  } catch (e) {
    console.error(e);
    return json(req, { error: (e as Error).message || "get-candles fail" }, 500);
  }
});

async function resolveOptionSid(
  strike: unknown,
  type: unknown,
  expiryIn: unknown,
): Promise<string> {
  const k = Number(strike);
  const side = String(type || "").toUpperCase();
  if (!Number.isFinite(k) || (side !== "CE" && side !== "PE")) return "";

  let expiry = String(expiryIn || "");
  if (!expiry) {
    const list = await fetchExpiryList();
    expiry = list[0] || "";
  }
  if (!expiry) return "";

  const raw = (await fetchOptionChain(expiry)) as {
    oc?: Record<
      string,
      {
        ce?: { security_id?: number; last_price?: number };
        pe?: { security_id?: number; last_price?: number };
      }
    >;
    last_price?: number;
  };

  const oc = raw?.oc || {};
  const row =
    oc[String(k)] ||
    oc[k.toFixed(6)] ||
    oc[`${k}.000000`] ||
    Object.entries(oc).find(([key]) => Number(key) === k)?.[1];

  if (!row) return "";
  const leg = side === "CE" ? row.ce : row.pe;
  return leg?.security_id != null ? String(leg.security_id) : "";
}
