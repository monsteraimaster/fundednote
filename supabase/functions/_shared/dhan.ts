/** Shared DhanHQ helpers for Funded Note edge functions */

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

export function json(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json" },
  });
}

export function dhanCreds() {
  const accessToken =
    Deno.env.get("DHAN_ACCESS_TOKEN") ||
    Deno.env.get("ACCESS_TOKEN") ||
    Deno.env.get("DHAN_TOKEN") ||
    "";
  const clientId =
    Deno.env.get("DHAN_CLIENT_ID") ||
    Deno.env.get("DHAN_CLIENTID") ||
    Deno.env.get("CLIENT_ID") ||
    "";
  return { accessToken, clientId };
}

let _tokenCache: { accessToken: string; clientId: string; at: number } | null = null;

/** Prefer live token from app_config (auto-renewed); fallback to secrets. */
export async function resolveDhanCreds(): Promise<{ accessToken: string; clientId: string }> {
  if (_tokenCache && Date.now() - _tokenCache.at < 60_000) {
    return { accessToken: _tokenCache.accessToken, clientId: _tokenCache.clientId };
  }

  let accessToken = "";
  let clientId = "";

  try {
    const { createClient } = await import("npm:@supabase/supabase-js@2");
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (url && key) {
      const admin = createClient(url, key);
      const { data } = await admin.from("app_config")
        .select("key, value")
        .in("key", ["dhan_access_token", "dhan_client_id"]);
      const map = Object.fromEntries((data ?? []).map((r: { key: string; value: string }) => [r.key, r.value]));
      accessToken = map.dhan_access_token || "";
      clientId = map.dhan_client_id || "";
    }
  } catch (e) {
    console.error("app_config token read fail:", e);
  }

  const env = dhanCreds();
  if (!accessToken) accessToken = env.accessToken;
  if (!clientId) clientId = env.clientId;

  if (!accessToken) throw new Error("DHAN_ACCESS_TOKEN missing (app_config + secrets)");

  _tokenCache = { accessToken, clientId, at: Date.now() };
  return { accessToken, clientId };
}

export async function dhanHeaders() {
  const { accessToken, clientId } = await resolveDhanCreds();
  const h: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "access-token": accessToken,
  };
  if (clientId) {
    h["client-id"] = clientId;
    h["dhanClientId"] = clientId;
  }
  return h;
}

export const NIFTY = {
  securityId: "13",
  exchangeSegment: "IDX_I",
  instrument: "INDEX",
} as const;

/** Format IST wall-clock for Dhan fromDate/toDate */
export function istStamp(d = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  return `${g("year")}-${g("month")}-${g("day")} ${g("hour")}:${g("minute")}:${g("second")}`;
}

export function istDateOnly(d = new Date()): string {
  return istStamp(d).slice(0, 10);
}

export function daysAgoIst(n: number): string {
  const d = new Date(Date.now() - n * 86400000);
  return istDateOnly(d);
}

export type Candle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

export function packCandles(raw: {
  open?: number[];
  high?: number[];
  low?: number[];
  close?: number[];
  volume?: number[];
  timestamp?: number[];
}): Candle[] {
  const ts = raw.timestamp || [];
  const out: Candle[] = [];
  for (let i = 0; i < ts.length; i++) {
    const t = Number(ts[i]);
    const o = Number(raw.open?.[i]);
    const h = Number(raw.high?.[i]);
    const l = Number(raw.low?.[i]);
    const c = Number(raw.close?.[i]);
    if (!Number.isFinite(t) || !Number.isFinite(c)) continue;
    out.push({
      time: t,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: Number(raw.volume?.[i]) || 0,
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

export async function dhanPost(path: string, body: unknown) {
  const res = await fetch(`https://api.dhan.co/v2${path}`, {
    method: "POST",
    headers: await dhanHeaders(),
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const msg =
      (data as { errorMessage?: string; message?: string; remarks?: string })?.errorMessage ||
      (data as { message?: string })?.message ||
      (data as { remarks?: string })?.remarks ||
      `Dhan ${res.status}`;
    throw new Error(String(msg));
  }
  return data;
}

export async function fetchIntraday(opts: {
  securityId: string;
  exchangeSegment: string;
  instrument: string;
  interval: number | string;
  fromDate: string;
  toDate: string;
  oi?: boolean;
}) {
  const raw = await dhanPost("/charts/intraday", {
    securityId: String(opts.securityId),
    exchangeSegment: opts.exchangeSegment,
    instrument: opts.instrument,
    interval: String(opts.interval),
    oi: !!opts.oi,
    fromDate: opts.fromDate,
    toDate: opts.toDate,
  });
  return packCandles(raw as Parameters<typeof packCandles>[0]);
}

/** Daily candles (Dhan /charts/historical). Dates are YYYY-MM-DD; toDate is exclusive. */
export async function fetchHistorical(opts: {
  securityId: string;
  exchangeSegment: string;
  instrument: string;
  fromDate: string;
  toDate: string;
  oi?: boolean;
}) {
  const raw = await dhanPost("/charts/historical", {
    securityId: String(opts.securityId),
    exchangeSegment: opts.exchangeSegment,
    instrument: opts.instrument,
    expiryCode: 0,
    oi: !!opts.oi,
    fromDate: opts.fromDate,
    toDate: opts.toDate,
  });
  return packCandles(raw as Parameters<typeof packCandles>[0]);
}

export async function fetchExpiryList(): Promise<string[]> {
  const data = await dhanPost("/optionchain/expirylist", {
    UnderlyingScrip: 13,
    UnderlyingSeg: "IDX_I",
  });
  if (Array.isArray(data)) return data as string[];
  const d = data as { data?: string[] | { data?: string[] }; status?: string };
  if (Array.isArray(d?.data)) return d.data;
  if (Array.isArray((d?.data as { data?: string[] })?.data)) {
    return (d.data as { data: string[] }).data;
  }
  return [];
}

export async function fetchOptionChain(expiry: string) {
  const data = await dhanPost("/optionchain", {
    UnderlyingScrip: 13,
    UnderlyingSeg: "IDX_I",
    Expiry: expiry,
  });
  // Normalize: always return { last_price, oc }
  const root = data as {
    data?: { last_price?: number; oc?: Record<string, unknown> };
    last_price?: number;
    oc?: Record<string, unknown>;
  };
  if (root?.data?.oc) return root.data;
  if (root?.oc) return { last_price: root.last_price, oc: root.oc };
  return root?.data || root;
}

let _futCache: { at: number; sid: string; expiry: string; symbol: string } | null = null;

/** Resolve nearest active Nifty index futures from Dhan scrip master */
export async function resolveNiftyFutures(): Promise<{
  securityId: string;
  expiry: string;
  symbol: string;
}> {
  if (_futCache && Date.now() - _futCache.at < 60 * 60 * 1000) {
    return {
      securityId: _futCache.sid,
      expiry: _futCache.expiry,
      symbol: _futCache.symbol,
    };
  }

  const res = await fetch("https://images.dhan.co/api-data/api-scrip-master.csv");
  if (!res.ok) throw new Error("Dhan scrip master download fail");
  const text = await res.text();
  const lines = text.split(/\r?\n/);
  if (lines.length < 2) throw new Error("Empty scrip master");

  const headers = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
  const idx = (name: string) => headers.indexOf(name);

  const iId = idx("SEM_SMST_SECURITY_ID");
  const iInst = idx("SEM_INSTRUMENT_NAME");
  const iSym = idx("SEM_TRADING_SYMBOL");
  const iCustom = idx("SEM_CUSTOM_SYMBOL");
  const iExp = idx("SEM_EXPIRY_DATE");
  const iExch = idx("SEM_EXM_EXCH_ID");

  const today = istDateOnly();
  const candidates: { sid: string; expiry: string; symbol: string }[] = [];

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw) continue;
    // CSV may contain quoted commas — simple split is usually fine for this master
    const cols = raw.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    if (iInst < 0 || cols[iInst] !== "FUTIDX") continue;
    if (iExch >= 0 && cols[iExch] && cols[iExch] !== "NSE") continue;

    const sym = (iSym >= 0 ? cols[iSym] : "") || "";
    const custom = (iCustom >= 0 ? cols[iCustom] : "") || "";
    const blob = `${sym} ${custom}`.toUpperCase();
    if (!blob.includes("NIFTY") || blob.includes("BANK") || blob.includes("FIN") || blob.includes("MID")) {
      continue;
    }
    // Prefer plain NIFTY futures (not BANKNIFTY etc.)
    if (!/(^|[^A-Z])NIFTY([^A-Z]|$)/.test(blob.replace("BANKNIFTY", "X").replace("FINNIFTY", "X").replace("MIDCPNIFTY", "X"))) {
      // fallback: trading symbol starts with NIFTY
      if (!sym.toUpperCase().startsWith("NIFTY")) continue;
      if (sym.toUpperCase().startsWith("NIFTYN") || sym.toUpperCase().includes("BANK")) continue;
    }

    let expiry = (iExp >= 0 ? cols[iExp] : "") || "";
    // normalize to YYYY-MM-DD if possible
    const m = expiry.match(/(\d{4}-\d{2}-\d{2})/);
    if (m) expiry = m[1];
    else {
      const d = new Date(expiry);
      if (!Number.isNaN(d.getTime())) expiry = d.toISOString().slice(0, 10);
    }
    if (!expiry || expiry < today) continue;

    const sid = String(cols[iId] || "").trim();
    if (!sid) continue;
    candidates.push({ sid, expiry, symbol: sym || custom || `NIFTY-FUT-${expiry}` });
  }

  candidates.sort((a, b) => a.expiry.localeCompare(b.expiry));
  const best = candidates[0];
  if (!best) throw new Error("No active Nifty futures in scrip master");

  _futCache = { at: Date.now(), sid: best.sid, expiry: best.expiry, symbol: best.symbol };
  return { securityId: best.sid, expiry: best.expiry, symbol: best.symbol };
}

export async function fetchQuote(segment: string, securityId: string) {
  const data = await dhanPost("/marketfeed/quote", {
    [segment]: [Number(securityId) || securityId],
  });
  const root = data as {
    data?: Record<string, Record<string, { last_price?: number; volume?: number; oi?: number }>>;
  };
  const bucket = root?.data?.[segment] || {};
  const q = bucket[String(securityId)] || bucket[Number(securityId) as unknown as string];
  return q || null;
}
