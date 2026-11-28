/**
 * get-candles — DhanHQ intraday OHLC proxy for terminal charts.
 * Secrets: DHAN_ACCESS_TOKEN (required), DHAN_CLIENT_ID (optional)
 *
 * Body:
 *  { kind?: "index"|"option", interval?: 1|5|15|25|60|1440 (1440 = daily),
 *    securityId?: string, strike?: number, type?: "CE"|"PE", expiry?: string,
 *    days?: number (intraday max 90 per Dhan request, daily max 3650),
 *    before?: number (unix sec; return candles strictly older, for scroll-back paging) }
 */
import {
  corsHeaders,
  fetchExpiryList,
  fetchHistorical,
  fetchIntraday,
  fetchOptionChain,
  istDateOnly,
  istStamp,
  json,
  NIFTY,
} from "../_shared/dhan.ts";

const ALLOWED = new Set([1, 5, 15, 25, 60, 1440]);
const DAY_MS = 86400000;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(req) });
  }
  try {
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const kindRaw = String(body.kind || "index").toLowerCase();
    const kind = kindRaw === "option" ? "option" : "index";
    let interval = Number(body.interval) || 5;
    if (!ALLOWED.has(interval)) interval = 5;
    const daily = interval === 1440;
    const days = Math.min(
      daily ? 3650 : 90,
      Math.max(1, Number(body.days) || (daily ? 1000 : interval >= 60 ? 12 : 5)),
    );
    const beforeSec = Number(body.before);
    const paging = Number.isFinite(beforeSec) && beforeSec > 0 && beforeSec * 1000 < Date.now();
    const endMs = paging ? beforeSec * 1000 : Date.now();
    const startDay = istDateOnly(new Date(endMs - days * DAY_MS));

    const fromDate = daily ? startDay : `${startDay} 09:15:00`;
    const toDate = daily
      ? istDateOnly(new Date(paging ? endMs : endMs + DAY_MS))
      : istStamp(new Date(paging ? endMs - 1000 : endMs));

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

    const candles = daily
      ? await fetchHistorical({ securityId, exchangeSegment, instrument, fromDate, toDate, oi: kind === "option" })
      : await fetchIntraday({
        securityId,
        exchangeSegment,
        instrument,
        interval,
        fromDate,
        toDate,
        oi: kind === "option",
      });
    const older = paging ? candles.filter((c) => c.time < beforeSec) : candles;

    return json(req, {
      source: "dhan",
      kind,
      securityId,
      interval,
      label,
      fromDate,
      toDate,
      candles: older,
      count: older.length,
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
