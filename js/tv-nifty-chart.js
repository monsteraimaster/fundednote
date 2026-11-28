/* TradingView Lightweight Charts — Nifty index (Funded Note terminal) */
(function (global) {
  "use strict";

  const LWC = global.LightweightCharts;
  if (!LWC) {
    console.error("LightweightCharts not loaded");
    return;
  }

  const api = {
    chart: null,
    candleSeries: null,
    volumeSeries: null,
    maFast: null,
    maSlow: null,
    emaFast: null,
    emaSlow: null,
    bbUpper: null,
    bbMid: null,
    bbLower: null,
    vwapSeries: null,
    rsiSeries: null,
    stUp: null,
    stDn: null,
    macdHist: null,
    macdLine: null,
    macdSig: null,
    atmLine: null,
    chartType: "candle",
    ha: [],
    candles: [],
    interval: 5,
    historyDays: 90,
    loading: false,
    loadingOlder: false,
    noMoreOlder: false,
    olderBefore: 0,
    olderEmpty: 0,
    lastLoadAt: 0,
    showVol: true,
    showAtm: true,
    showMa: false,
    showEma: true,
    showBb: false,
    showVwap: false,
    showRsi: false,
    showSt: false,
    showMacd: false,
  };

  const TYPE_KEY = "fn_lwc_type_v1";
  const CHART_TYPES = { candle: "Candles", ha: "Heikin Ashi", bar: "Bars", line: "Line", area: "Area" };

  const IND_KEY = "fn_lwc_ind_v2";

  function loadInd() {
    try {
      const raw = JSON.parse(localStorage.getItem(IND_KEY) || "{}");
      if (raw && typeof raw === "object") {
        api.showVol = raw.VOL !== false;
        api.showAtm = raw.ATM !== false;
        api.showMa = !!raw.MA;
        api.showEma = raw.EMA !== false;
        api.showBb = !!raw.BB;
        api.showVwap = !!raw.VWAP;
        api.showRsi = !!raw.RSI;
        api.showSt = !!raw.ST;
        api.showMacd = !!raw.MACD;
      }
      const t = localStorage.getItem(TYPE_KEY);
      if (CHART_TYPES[t]) api.chartType = t;
    } catch (_) {}
  }

  function saveInd() {
    try {
      localStorage.setItem(IND_KEY, JSON.stringify({
        VOL: api.showVol, ATM: api.showAtm, MA: api.showMa, EMA: api.showEma,
        BB: api.showBb, VWAP: api.showVwap, RSI: api.showRsi, ST: api.showSt, MACD: api.showMacd
      }));
      localStorage.setItem(TYPE_KEY, api.chartType);
    } catch (_) {}
  }

  function $(id) { return document.getElementById(id); }

  function setStatus(msg, isErr) {
    const el = $("chartStatus");
    if (!el) return;
    if (!msg) { el.classList.add("hidden"); return; }
    el.textContent = msg;
    el.classList.toggle("err", !!isErr);
    el.classList.remove("hidden");
  }

  /** Chart axis in IST wall-clock (LWC labels are UTC-based) */
  const IST_SEC = 5.5 * 3600;

  function toChartTime(utcSec) {
    return Math.floor(Number(utcSec)) + IST_SEC;
  }

  function historyDaysForInterval(mins) {
    const m = Number(mins) || 5;
    if (m >= 1440) return 1500; // daily: ~6 years
    if (m <= 1) return 15;      // 1m is heavy; older loads on scroll-back
    return 90;                  // Dhan intraday max per request
  }

  function bucketTime(tsSec, mins) {
    const s = mins * 60;
    return Math.floor(tsSec / s) * s;
  }

  function normalizeCandles(rows) {
    if (!Array.isArray(rows)) return [];
    const out = [];
    let prev = 0;
    for (const r of rows) {
      let t = Number(r.time);
      if (!Number.isFinite(t)) continue;
      if (t > 1e12) t = Math.floor(t / 1000);
      t = toChartTime(t);
      if (api.interval >= 1440) t = bucketTime(t, 1440);
      if (t <= prev) continue;
      prev = t;
      const o = +Number(r.open).toFixed(2);
      const h = +Number(r.high).toFixed(2);
      const l = +Number(r.low).toFixed(2);
      const c = +Number(r.close).toFixed(2);
      if (![o, h, l, c].every(Number.isFinite)) continue;
      out.push({ time: t, open: o, high: h, low: l, close: c, volume: Number(r.volume) || 0 });
    }
    return out;
  }

  function buildFallback(price, tsMs, count) {
    const px = Number(price);
    if (!Number.isFinite(px)) return [];
    const step = api.interval * 60;
    const end = bucketTime(toChartTime(Math.floor((tsMs || Date.now()) / 1000)), api.interval);
    const out = [];
    let last = px;
    for (let i = (count || 80) - 1; i >= 0; i--) {
      const time = end - i * step;
      const wave = Math.sin(i * 0.35) * px * 0.0008;
      const o = +last.toFixed(2);
      const c = +(last + wave).toFixed(2);
      out.push({
        time, open: o,
        high: +(Math.max(o, c) + px * 0.0003).toFixed(2),
        low: +(Math.min(o, c) - px * 0.0003).toFixed(2),
        close: c, volume: Math.floor(800 + Math.random() * 400)
      });
      last = c;
    }
    return out;
  }

  function updateOhlc() {
    const el = $("ohlcEl");
    if (!el) return;
    const c = api.candles[api.candles.length - 1];
    if (!c) { el.innerHTML = "<span>OHLC —</span>"; return; }
    const prev = api.candles[api.candles.length - 2]?.close ?? c.open;
    const chg = c.close - prev;
    const cls = chg >= 0 ? "up" : "down";
    el.innerHTML =
      `<span><i>O</i><b>${c.open.toFixed(2)}</b></span>` +
      `<span><i>H</i><b>${c.high.toFixed(2)}</b></span>` +
      `<span><i>L</i><b>${c.low.toFixed(2)}</b></span>` +
      `<span class="${cls}"><i>C</i><b>${c.close.toFixed(2)}</b></span>` +
      `<span class="${cls}"><i>Δ</i><b>${chg >= 0 ? "+" : ""}${chg.toFixed(2)}</b></span>`;
  }

  function sma(data, period) {
    const out = [];
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      sum += data[i].close;
      if (i >= period) sum -= data[i - period].close;
      if (i >= period - 1) out.push({ time: data[i].time, value: +(sum / period).toFixed(2) });
    }
    return out;
  }

  function ema(data, period) {
    const out = [];
    if (!data.length) return out;
    const k = 2 / (period + 1);
    let prev = data[0].close;
    for (let i = 0; i < data.length; i++) {
      const v = i === 0 ? data[i].close : data[i].close * k + prev * (1 - k);
      prev = v;
      if (i >= period - 1) out.push({ time: data[i].time, value: +v.toFixed(2) });
    }
    return out;
  }

  function bollinger(data, period, mult) {
    const mid = [];
    const upper = [];
    const lower = [];
    for (let i = period - 1; i < data.length; i++) {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += data[j].close;
      const mean = sum / period;
      let varSum = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const d = data[j].close - mean;
        varSum += d * d;
      }
      const sd = Math.sqrt(varSum / period);
      const t = data[i].time;
      mid.push({ time: t, value: +mean.toFixed(2) });
      upper.push({ time: t, value: +(mean + mult * sd).toFixed(2) });
      lower.push({ time: t, value: +(mean - mult * sd).toFixed(2) });
    }
    return { mid, upper, lower };
  }

  function vwap(data) {
    const out = [];
    let cumPv = 0;
    let cumV = 0;
    for (const b of data) {
      const typ = (b.high + b.low + b.close) / 3;
      const vol = b.volume || 1;
      cumPv += typ * vol;
      cumV += vol;
      out.push({ time: b.time, value: +(cumPv / cumV).toFixed(2) });
    }
    return out;
  }

  function rsi(data, period) {
    const out = [];
    if (data.length < period + 1) return out;
    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= period; i++) {
      const d = data[i].close - data[i - 1].close;
      if (d >= 0) gains += d; else losses -= d;
    }
    let avgGain = gains / period;
    let avgLoss = losses / period;
    const firstRs = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    out.push({ time: data[period].time, value: +firstRs.toFixed(2) });
    for (let i = period + 1; i < data.length; i++) {
      const d = data[i].close - data[i - 1].close;
      const gain = d > 0 ? d : 0;
      const loss = d < 0 ? -d : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      const rs = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
      out.push({ time: data[i].time, value: +rs.toFixed(2) });
    }
    return out;
  }

  function supertrend(data, period, mult) {
    const up = [], dn = [];
    let atr = 0, fUp = 0, fDn = 0, trend = 1;
    for (let i = 0; i < data.length; i++) {
      const b = data[i], pc = i ? data[i - 1].close : b.close;
      const tr = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
      atr = i < period ? (atr * i + tr) / (i + 1) : (atr * (period - 1) + tr) / period;
      const mid = (b.high + b.low) / 2;
      const bUp = mid - mult * atr, bDn = mid + mult * atr;
      if (i === 0) { fUp = bUp; fDn = bDn; continue; }
      fUp = pc > fUp ? Math.max(bUp, fUp) : bUp;
      fDn = pc < fDn ? Math.min(bDn, fDn) : bDn;
      if (trend === 1 && b.close < fUp) trend = -1;
      else if (trend === -1 && b.close > fDn) trend = 1;
      if (i < period) continue;
      up.push(trend === 1 ? { time: b.time, value: +fUp.toFixed(2) } : { time: b.time });
      dn.push(trend === -1 ? { time: b.time, value: +fDn.toFixed(2) } : { time: b.time });
    }
    return { up, dn };
  }

  function macd(data) {
    const line = [], sig = [], hist = [];
    let e12 = 0, e26 = 0, s9 = 0;
    for (let i = 0; i < data.length; i++) {
      const c = data[i].close;
      e12 = i ? c * (2 / 13) + e12 * (11 / 13) : c;
      e26 = i ? c * (2 / 27) + e26 * (25 / 27) : c;
      const m = e12 - e26;
      s9 = i ? m * 0.2 + s9 * 0.8 : m;
      if (i < 26) continue;
      const t = data[i].time, h = m - s9;
      line.push({ time: t, value: +m.toFixed(2) });
      sig.push({ time: t, value: +s9.toFixed(2) });
      hist.push({ time: t, value: +h.toFixed(2), color: h >= 0 ? "rgba(0,200,83,.55)" : "rgba(255,59,74,.55)" });
    }
    return { line, sig, hist };
  }

  function haBar(i) {
    const b = api.candles[i];
    const p = api.ha[i - 1];
    const close = (b.open + b.high + b.low + b.close) / 4;
    const open = p ? (p.open + p.close) / 2 : (b.open + b.close) / 2;
    return {
      time: b.time, open: +open.toFixed(2), close: +close.toFixed(2),
      high: +Math.max(b.high, open, close).toFixed(2), low: +Math.min(b.low, open, close).toFixed(2)
    };
  }

  function mainPoint(i) {
    const b = api.candles[i];
    if (api.chartType === "line" || api.chartType === "area") return { time: b.time, value: b.close };
    if (api.chartType === "ha") return (api.ha[i] = haBar(i));
    return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
  }

  function makeMainSeries() {
    const t = api.chartType;
    if (t === "line") return api.chart.addLineSeries({ color: "#4C8DFF", lineWidth: 2 });
    if (t === "area") return api.chart.addAreaSeries({ lineColor: "#4C8DFF", topColor: "rgba(76,141,255,.35)", bottomColor: "rgba(76,141,255,0)", lineWidth: 2 });
    if (t === "bar") return api.chart.addBarSeries({ upColor: "#00C853", downColor: "#FF3B4A", thinBars: false });
    return api.chart.addCandlestickSeries({
      upColor: "#00C853", downColor: "#FF3B4A", borderVisible: false,
      wickUpColor: "#00C853", wickDownColor: "#FF3B4A"
    });
  }

  function setMainData() {
    if (!api.candleSeries) return;
    api.ha = [];
    const pts = [];
    for (let i = 0; i < api.candles.length; i++) pts.push(mainPoint(i));
    api.candleSeries.setData(pts);
  }

  function setChartType(t) {
    if (!CHART_TYPES[t] || !api.chart) return;
    api.chartType = t;
    saveInd();
    if (api.atmLine) { try { api.candleSeries.removePriceLine(api.atmLine); } catch (_) {} api.atmLine = null; }
    try { api.chart.removeSeries(api.candleSeries); } catch (_) {}
    api.candleSeries = makeMainSeries();
    setMainData();
    syncAtm(global.lastSpot, global.chain?.atm);
    syncToolButtons();
  }

  function screenshot() {
    if (!api.chart) return;
    const shot = api.chart.takeScreenshot();
    const overlay = document.querySelector("#chartHost canvas.draw-layer");
    if (overlay && overlay.width) {
      try { shot.getContext("2d").drawImage(overlay, 0, 0, shot.width, shot.height); } catch (_) {}
    }
    const a = document.createElement("a");
    a.download = `nifty-${api.interval}m-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.png`;
    a.href = shot.toDataURL("image/png");
    a.click();
  }

  function ensureLine(key, opts) {
    if (!api[key]) api[key] = api.chart.addLineSeries(opts);
    return api[key];
  }

  function dropSeries(key) {
    if (api[key]) {
      try { api.chart.removeSeries(api[key]); } catch (_) {}
      api[key] = null;
    }
  }

  function applyOverlays() {
    if (!api.candleSeries || !api.candles.length) return;
    const subs = [api.showRsi && "rsi", api.showMacd && "macd"].filter(Boolean);
    const P = 0.16, subH = P * subs.length;
    const bottom = subH + (api.showVol ? 0.16 : 0.05);
    try {
      api.chart.priceScale("right").applyOptions({
        scaleMargins: { top: 0.06, bottom }
      });
    } catch (_) {}
    const subMargins = key => {
      const i = subs.indexOf(key);
      return { top: 1 - P * (i + 1) + 0.025, bottom: P * i + 0.005 };
    };

    if (api.showMa) {
      ensureLine("maFast", { color: "#E0B34E", lineWidth: 1, priceFormat: { type: "price", precision: 2 } }).setData(sma(api.candles, 9));
      ensureLine("maSlow", { color: "#8A7CBC", lineWidth: 1, priceFormat: { type: "price", precision: 2 } }).setData(sma(api.candles, 21));
    } else {
      dropSeries("maFast");
      dropSeries("maSlow");
    }

    if (api.showEma) {
      ensureLine("emaFast", { color: "#00C853", lineWidth: 1, priceFormat: { type: "price", precision: 2 } }).setData(ema(api.candles, 9));
      ensureLine("emaSlow", { color: "#FF3B4A", lineWidth: 1, priceFormat: { type: "price", precision: 2 } }).setData(ema(api.candles, 21));
    } else {
      dropSeries("emaFast");
      dropSeries("emaSlow");
    }

    if (api.showBb) {
      const bb = bollinger(api.candles, 20, 2);
      ensureLine("bbUpper", { color: "rgba(138,124,188,.55)", lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, priceFormat: { type: "price", precision: 2 } }).setData(bb.upper);
      ensureLine("bbMid", { color: "rgba(242,244,248,.35)", lineWidth: 1, priceFormat: { type: "price", precision: 2 } }).setData(bb.mid);
      ensureLine("bbLower", { color: "rgba(138,124,188,.55)", lineWidth: 1, lineStyle: LWC.LineStyle.Dashed, priceFormat: { type: "price", precision: 2 } }).setData(bb.lower);
    } else {
      dropSeries("bbUpper");
      dropSeries("bbMid");
      dropSeries("bbLower");
    }

    if (api.showVwap) {
      ensureLine("vwapSeries", { color: "#E0B34E", lineWidth: 2, priceFormat: { type: "price", precision: 2 } }).setData(vwap(api.candles));
    } else {
      dropSeries("vwapSeries");
    }

    if (api.showRsi) {
      if (!api.rsiSeries) {
        api.rsiSeries = api.chart.addLineSeries({
          color: "#C9B8F0",
          lineWidth: 1,
          priceScaleId: "rsi",
          priceFormat: { type: "price", precision: 1 }
        });
      }
      api.chart.priceScale("rsi").applyOptions({ scaleMargins: subMargins("rsi"), borderVisible: false });
      api.rsiSeries.setData(rsi(api.candles, 14));
    } else {
      dropSeries("rsiSeries");
    }

    if (api.showMacd) {
      if (!api.macdHist) api.macdHist = api.chart.addHistogramSeries({ priceScaleId: "macd", priceLineVisible: false, lastValueVisible: false, priceFormat: { type: "price", precision: 2 } });
      const m = macd(api.candles);
      api.macdHist.setData(m.hist);
      ensureLine("macdLine", { color: "#4C8DFF", lineWidth: 1, priceScaleId: "macd", priceLineVisible: false, lastValueVisible: false }).setData(m.line);
      ensureLine("macdSig", { color: "#FF9F43", lineWidth: 1, priceScaleId: "macd", priceLineVisible: false, lastValueVisible: false }).setData(m.sig);
      api.chart.priceScale("macd").applyOptions({ scaleMargins: subMargins("macd"), borderVisible: false });
    } else {
      dropSeries("macdHist");
      dropSeries("macdLine");
      dropSeries("macdSig");
    }

    if (api.showSt) {
      const st = supertrend(api.candles, 10, 3);
      ensureLine("stUp", { color: "#00C853", lineWidth: 2, priceLineVisible: false, lastValueVisible: false }).setData(st.up);
      ensureLine("stDn", { color: "#FF3B4A", lineWidth: 2, priceLineVisible: false, lastValueVisible: false }).setData(st.dn);
    } else {
      dropSeries("stUp");
      dropSeries("stDn");
    }

    if (api.volumeSeries) {
      if (api.showVol) {
        api.volumeSeries.setData(api.candles.map(b => ({
          time: b.time,
          value: b.volume || 0,
          color: b.close >= b.open ? "rgba(0,200,83,.35)" : "rgba(255,59,74,.35)"
        })));
        api.volumeSeries.applyOptions({ visible: true });
        api.chart.priceScale("").applyOptions({ scaleMargins: { top: 1 - subH - 0.13, bottom: subH } });
      } else {
        api.volumeSeries.applyOptions({ visible: false });
      }
    }

    syncAtm(global.lastSpot, global.chain?.atm);
  }

  function syncAtm(lastSpot, atmRaw) {
    if (!api.candleSeries) return;
    if (api.atmLine) {
      try { api.candleSeries.removePriceLine(api.atmLine); } catch (_) {}
      api.atmLine = null;
    }
    if (!api.showAtm) return;
    const atm = Number(atmRaw ?? (lastSpot != null ? Math.round(lastSpot / 50) * 50 : NaN));
    if (!Number.isFinite(atm)) return;
    api.atmLine = api.candleSeries.createPriceLine({
      price: atm,
      color: "#8A7CBC",
      lineWidth: 1,
      lineStyle: LWC.LineStyle.Dashed,
      axisLabelVisible: true,
      title: "ATM"
    });
  }

  function setData(rows, { fit = true } = {}) {
    api.candles = rows;
    if (!api.candleSeries) return;
    setMainData();
    applyOverlays();
    updateOhlc();
    if (fit) { try { api.chart.timeScale().fitContent(); } catch (_) {} }
  }

  async function fetchCandles(daysOverride, beforeUtcSec) {
    const days = daysOverride ?? api.historyDays ?? historyDaysForInterval(api.interval);
    const body = { kind: "index", interval: api.interval, days };
    if (beforeUtcSec) body.before = beforeUtcSec;
    const { data, error } = await global.db.functions.invoke("get-candles", { body });
    if (error || data?.error) {
      console.warn("get-candles", error || data?.error);
      return [];
    }
    return normalizeCandles(data.candles);
  }

  async function reload() {
    if (!api.chart) { init(); return false; }
    setStatus("Dhan candles loading…");
    api.loading = true;
    try {
      const iv = api.interval;
      let rows = await fetchCandles();
      if (iv !== api.interval) return false;
      if (!rows.length && global.lastSpot != null) rows = buildFallback(global.lastSpot);
      // Periodic refresh: keep scroll-back history and the user's view.
      const keep = rows.length && api.candles.length && api.loadedInterval === iv;
      if (keep) {
        const older = api.candles.filter(c => c.time < rows[0].time);
        setData(older.concat(rows), { fit: false });
      } else {
        setData(rows);
        api.loadedInterval = iv;
        api.olderBefore = rows.length ? rows[0].time - IST_SEC : 0;
      }
      if (rows.length) {
        setStatus(null);
        api.lastLoadAt = Date.now();
      } else {
        setStatus("No candle data — market closed or feed issue", true);
      }
      return !!rows.length;
    } catch (e) {
      console.error(e);
      if (global.lastSpot != null) {
        setData(buildFallback(global.lastSpot));
        setStatus(null);
        return true;
      }
      setStatus("Chart load failed — refresh page", true);
      return false;
    } finally {
      api.loading = false;
    }
  }

  async function loadOlder() {
    if (api.loadingOlder || api.noMoreOlder || api.loading || !api.candles.length || !api.olderBefore) return;
    api.loadingOlder = true;
    const iv = api.interval, first = api.candles[0].time;
    const days = historyDaysForInterval(iv);
    const before = Math.min(api.olderBefore, first - IST_SEC);
    try {
      const rows = await fetchCandles(days, before);
      if (iv !== api.interval || !api.candles.length || api.candles[0].time !== first) return;
      const older = rows.filter(r => r.time < first);
      if (!older.length) {
        // Gap (holidays / feed limit): step further back, give up after a few empty windows.
        api.olderBefore = before - days * 86400;
        if (++api.olderEmpty >= 3) api.noMoreOlder = true;
        return;
      }
      api.olderEmpty = 0;
      api.olderBefore = older[0].time - IST_SEC;
      const ts = api.chart.timeScale();
      const range = ts.getVisibleLogicalRange();
      setData(older.concat(api.candles), { fit: false });
      if (range) ts.setVisibleLogicalRange({ from: range.from + older.length, to: range.to + older.length });
    } catch (e) {
      console.warn("older candles", e);
    } finally {
      api.loadingOlder = false;
    }
  }

  /** NSE cash session: Mon–Fri 09:15–15:30 IST. */
  function inSession(ms) {
    const d = new Date(ms + IST_SEC * 1000);
    const wd = d.getUTCDay(), m = d.getUTCHours() * 60 + d.getUTCMinutes();
    return wd >= 1 && wd <= 5 && m >= 555 && m <= 930;
  }

  function pushPrice(price, tsMs) {
    if (!api.candleSeries || price == null || !Number.isFinite(price)) return;
    const px = +Number(price).toFixed(2);
    const time = bucketTime(toChartTime(Math.floor((tsMs || Date.now()) / 1000)), api.interval);
    const last = api.candles[api.candles.length - 1];
    let bar;
    if (!last || last.time !== time) {
      if (!inSession(tsMs || Date.now())) return; // no bars for weekends / off-hours polls
      bar = { time, open: px, high: px, low: px, close: px, volume: 0 };
      api.candles.push(bar);
      // Keep ~1 month of 5m bars (or more for higher TF)
      const maxBars = 60000;
      if (api.candles.length > maxBars) {
        api.candles.splice(0, api.candles.length - maxBars);
        if (api.chartType === "ha") { setMainData(); }
      }
    } else {
      last.high = Math.max(last.high, px);
      last.low = Math.min(last.low, px);
      last.close = px;
      bar = last;
    }
    // Hot path: only update candle + OHLC (skip full indicator recompute)
    api.candleSeries.update(mainPoint(api.candles.length - 1));
    if (api.showVol && api.volumeSeries) {
      api.volumeSeries.update({
        time: bar.time,
        value: bar.volume || 0,
        color: bar.close >= bar.open ? "rgba(0,200,83,.35)" : "rgba(255,59,74,.35)"
      });
    }
    updateOhlc();
    setStatus(null);
  }

  const IND_LABEL = {
    EMA: "EMA 9/21", MA: "SMA 9/21", BB: "BB 20,2", VWAP: "VWAP", ST: "Supertrend 10,3",
    RSI: "RSI 14", MACD: "MACD 12,26,9", VOL: "Volume", ATM: "ATM line"
  };

  function indState() {
    return {
      VOL: api.showVol, ATM: api.showAtm, MA: api.showMa, EMA: api.showEma,
      BB: api.showBb, VWAP: api.showVwap, RSI: api.showRsi, ST: api.showSt, MACD: api.showMacd
    };
  }

  function syncToolButtons() {
    const map = indState();
    document.querySelectorAll("#chartTools [data-ind]").forEach(btn => {
      btn.classList.toggle("on", !!map[btn.dataset.ind]);
    });
    document.querySelectorAll("#chartTools [data-type]").forEach(btn => {
      btn.classList.toggle("on", btn.dataset.type === api.chartType);
    });
    const lbl = $("typeLbl");
    if (lbl) lbl.textContent = CHART_TYPES[api.chartType];
    const chips = $("indChips");
    if (chips) {
      chips.innerHTML = Object.keys(IND_LABEL).filter(k => map[k] && k !== "ATM" && k !== "VOL")
        .map(k => `<span class="ind-chip">${IND_LABEL[k]}<button type="button" data-ind="${k}" title="Remove">×</button></span>`).join("");
    }
  }

  function toggleInd(name) {
    if (name === "VOL") api.showVol = !api.showVol;
    else if (name === "ATM") api.showAtm = !api.showAtm;
    else if (name === "MA") api.showMa = !api.showMa;
    else if (name === "EMA") api.showEma = !api.showEma;
    else if (name === "BB") api.showBb = !api.showBb;
    else if (name === "VWAP") api.showVwap = !api.showVwap;
    else if (name === "RSI") api.showRsi = !api.showRsi;
    else if (name === "ST") api.showSt = !api.showSt;
    else if (name === "MACD") api.showMacd = !api.showMacd;
    else return;
    saveInd();
    syncToolButtons();
    applyOverlays();
  }

  function fit() {
    try { api.chart?.timeScale().fitContent(); } catch (_) {}
  }

  function zoom(dir) {
    if (!api.chart) return;
    try {
      const ts = api.chart.timeScale();
      const range = ts.getVisibleLogicalRange();
      if (!range) return;
      const mid = (range.from + range.to) / 2;
      const span = range.to - range.from;
      const next = dir < 0 ? span * 0.8 : span * 1.25;
      ts.setVisibleLogicalRange({ from: mid - next / 2, to: mid + next / 2 });
    } catch (_) {}
  }

  function goLive() {
    if (!api.chart || !api.candles.length) return;
    try {
      api.chart.timeScale().scrollToRealTime();
    } catch (_) {
      fit();
    }
  }

  function init() {
    if (api.chart) return;
    if (!LWC) {
      setStatus("TradingView charts load fail — hard refresh", true);
      return;
    }
    const root = $("tvChart");
    if (!root) return;
    loadInd();

    api.chart = LWC.createChart(root, {
      layout: {
        background: { type: LWC.ColorType.Solid, color: "#07090D" },
        textColor: "#8B93A7",
        fontFamily: "'IBM Plex Mono', monospace",
        fontSize: 11
      },
      grid: {
        vertLines: { color: "#12161E" },
        horzLines: { color: "#12161E" }
      },
      crosshair: {
        mode: LWC.CrosshairMode.Normal,
        vertLine: { color: "#6B7285", style: LWC.LineStyle.Dashed, labelBackgroundColor: "#8B93A7" },
        horzLine: { color: "#6B7285", style: LWC.LineStyle.Dashed, labelBackgroundColor: "#8B93A7" }
      },
      rightPriceScale: { borderColor: "#2A3040", scaleMargins: { top: 0.06, bottom: 0.18 } },
      timeScale: {
        borderColor: "#2A3040",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6
      },
      handleScroll: { vertTouchDrag: false }
    });

    api.candleSeries = makeMainSeries();

    api.volumeSeries = api.chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "",
      priceLineVisible: false,
      lastValueVisible: false,
      scaleMargins: { top: 0.82, bottom: 0 }
    });

    syncToolButtons();

    const host = $("chartHost");
    if (host) {
      new ResizeObserver(() => {
        if (!api.chart || !root.isConnected) return;
        const { clientWidth: w, clientHeight: h } = host;
        if (w > 0 && h > 0) api.chart.applyOptions({ width: w, height: h });
      }).observe(host);
      const { clientWidth: w, clientHeight: h } = host;
      if (w > 0 && h > 0) api.chart.applyOptions({ width: w, height: h });
    }

    window.addEventListener("resize", () => {
      if (!api.chart || !host) return;
      api.chart.applyOptions({ width: host.clientWidth, height: host.clientHeight });
    });

    api.chart.timeScale().subscribeVisibleLogicalRangeChange(r => {
      if (r && r.from < 30) loadOlder();
    });

    api.historyDays = historyDaysForInterval(api.interval);
    reload();
  }

  async function setIntervalMins(mins) {
    api.interval = Number(mins) || 5;
    api.historyDays = historyDaysForInterval(api.interval);
    api.candles = [];
    api.loadedInterval = null;
    api.noMoreOlder = false;
    api.olderEmpty = 0;
    api.olderBefore = 0;
    try { api.chart?.applyOptions({ timeScale: { timeVisible: api.interval < 1440 } }); } catch (_) {}
    await reload();
  }

  global.FNChart = {
    init,
    reload,
    pushPrice,
    syncAtm,
    setIntervalMins,
    toggleInd,
    fit,
    zoom,
    goLive,
    setChartType,
    screenshot,
    get chart() { return api.chart; },
    get series() { return api.candleSeries; },
    get candles() { return api.candles; },
    get interval() { return api.interval; },
    get chartType() { return api.chartType; },
    get ha() { return api.ha; },
    get historyState() { return { loading: api.loading, loadingOlder: api.loadingOlder, noMoreOlder: api.noMoreOlder, olderBefore: api.olderBefore }; },
    loadOlder,
    get lastLoadAt() { return api.lastLoadAt; },
    get ready() { return !!api.chart; }
  };
})(window);
