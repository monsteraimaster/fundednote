import { v2Disabled } from "../_shared/v2-guard.ts";
/**
 * get-chain — live Nifty spot + option chain via DhanHQ,
 * and upsert instruments + live_prices so place-order can fill.
 * Secrets: DHAN_ACCESS_TOKEN, SUPABASE_SERVICE_ROLE_KEY (auto), SUPABASE_URL (auto)
 */
import { createClient } from "npm:@supabase/supabase-js@2";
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

type OcSide = {
  security_id?: number;
  last_price?: number;
  oi?: number;
  volume?: number;
  implied_volatility?: number;
  greeks?: { delta?: number; theta?: number; gamma?: number; vega?: number };
};

function packSide(side?: OcSide) {
  if (!side) {
    return {
      ltp: null as number | null,
      sid: null as string | null,
      oi: null as number | null,
      vol: null as number | null,
      iv: null as number | null,
      delta: null as number | null,
      theta: null as number | null,
      gamma: null as number | null,
      vega: null as number | null,
    };
  }
  const n = (v: unknown) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    ltp: n(side.last_price),
    sid: side.security_id != null ? String(side.security_id) : null,
    oi: n(side.oi),
    vol: n(side.volume),
    iv: n(side.implied_volatility),
    delta: n(side.greeks?.delta),
    theta: n(side.greeks?.theta),
    gamma: n(side.greeks?.gamma),
    vega: n(side.greeks?.vega),
  };
}

Deno.serve(async (req) => {
  const __off = v2Disabled(req, "get-chain"); if (__off) return __off;
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders(req) });
  }
  try {
    const expiries = await fetchExpiryList();
    const expiry = expiries[0];
    if (!expiry) return json(req, { error: "No Nifty expiry from Dhan" }, 502);

    const chainRaw = (await fetchOptionChain(expiry)) as {
      last_price?: number;
      oc?: Record<string, { ce?: OcSide; pe?: OcSide }>;
    };

    let spot = Number(chainRaw?.last_price);
    if (!Number.isFinite(spot)) {
      const candles = await fetchIntraday({
        securityId: NIFTY.securityId,
        exchangeSegment: NIFTY.exchangeSegment,
        instrument: NIFTY.instrument,
        interval: 1,
        fromDate: `${daysAgoIst(2)} 09:15:00`,
        toDate: istStamp(),
      });
      spot = candles[candles.length - 1]?.close ?? NaN;
    }
    if (!Number.isFinite(spot)) {
      return json(req, { error: "Spot unavailable from Dhan" }, 502);
    }

    const oc = chainRaw?.oc || {};
    const strikes = Object.entries(oc)
      .map(([key, row]) => {
        const strike = Number(key);
        if (!Number.isFinite(strike)) return null;
        const ce = packSide(row?.ce);
        const pe = packSide(row?.pe);
        return {
          strike,
          ce: ce.ltp,
          pe: pe.ltp,
          ce_sid: ce.sid,
          pe_sid: pe.sid,
          ce_oi: ce.oi,
          pe_oi: pe.oi,
          ce_vol: ce.vol,
          pe_vol: pe.vol,
          ce_iv: ce.iv,
          pe_iv: pe.iv,
          ce_delta: ce.delta,
          pe_delta: pe.delta,
          ce_theta: ce.theta,
          pe_theta: pe.theta,
          ce_gamma: ce.gamma,
          pe_gamma: pe.gamma,
          ce_vega: ce.vega,
          pe_vega: pe.vega,
        };
      })
      .filter(Boolean)
      .sort((a, b) => (a!.strike as number) - (b!.strike as number)) as Array<{
      strike: number;
      ce: number | null;
      pe: number | null;
      ce_sid: string | null;
      pe_sid: string | null;
      ce_oi: number | null;
      pe_oi: number | null;
      ce_vol: number | null;
      pe_vol: number | null;
      ce_iv: number | null;
      pe_iv: number | null;
      ce_delta: number | null;
      pe_delta: number | null;
      ce_theta: number | null;
      pe_theta: number | null;
      ce_gamma: number | null;
      pe_gamma: number | null;
      ce_vega: number | null;
      pe_vega: number | null;
    }>;

    const atm = Math.round(spot / 50) * 50;
    // Tight band → faster upsert, enough for ATM instant desk (±10 strikes)
    const near = strikes.filter((s) => Math.abs(s.strike - atm) <= 1000);
    const outStrikes = near.length ? near : strikes;
    const now = new Date().toISOString();

    const instrumentRows: Array<{
      id: string;
      symbol: string;
      expiry: string;
      strike: number;
      opt_type: string;
      dhan_security_id: string | null;
      is_active: boolean;
    }> = [];
    const priceRows: Array<{
      instrument_id: string;
      ltp: number;
      updated_at: string;
    }> = [];

    for (const s of outStrikes) {
      for (const side of ["CE", "PE"] as const) {
        const ltp = side === "CE" ? s.ce : s.pe;
        if (ltp == null || !Number.isFinite(ltp)) continue;
        const sid = side === "CE" ? s.ce_sid : s.pe_sid;
        const id = `NIFTY-${expiry}-${s.strike}-${side}`;
        instrumentRows.push({
          id,
          symbol: "NIFTY",
          expiry,
          strike: s.strike,
          opt_type: side,
          dhan_security_id: sid,
          is_active: true,
        });
        priceRows.push({ instrument_id: id, ltp: Number(ltp), updated_at: now });
      }
    }

    // Cache for place-order / close-position — don't block UI tick on upsert
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    let cached = 0;
    if (supabaseUrl && serviceKey && instrumentRows.length) {
      cached = instrumentRows.length;
      const upsertJob = (async () => {
        const sb = createClient(supabaseUrl, serviceKey);
        const [iRes, pRes] = await Promise.all([
          sb.from("instruments").upsert(instrumentRows, { onConflict: "id" }),
          sb.from("live_prices").upsert(priceRows, { onConflict: "instrument_id" }),
        ]);
        if (iRes.error) console.error("instruments upsert", iRes.error);
        if (pRes.error) console.error("live_prices upsert", pRes.error);
      })();
      try {
        // @ts-ignore
        if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) {
          // @ts-ignore
          EdgeRuntime.waitUntil(upsertJob);
        } else {
          upsertJob.catch((e) => console.error("upsert bg", e));
        }
      } catch (_) {
        upsertJob.catch((e) => console.error("upsert bg", e));
      }
    } else {
      console.warn("skip DB cache — missing service role or empty rows");
    }

    return json(req, {
      source: "dhan",
      spot,
      atm,
      expiry,
      ts: now,
      strikes: outStrikes,
      cached,
    });
  } catch (e) {
    console.error(e);
    return json(req, { error: (e as Error).message || "get-chain fail" }, 500);
  }
});
