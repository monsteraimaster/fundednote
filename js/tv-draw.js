/* Drawing tools over the Lightweight Charts pane (trend, ray, h/v line, rectangle, fib, measure) */
(function (global) {
  "use strict";

  const KEY = "fn_draw_v1";
  const MAX_ITEMS = 200;
  const TWO_POINT = new Set(["trend", "ray", "rect", "fib", "measure"]);
  const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  const COLOR = "#4C8DFF";

  let host = null, cvs = null, ctx = null, dpr = 1;
  let tool = "cursor", draft = null, selId = null, hover = null;
  let magnet = false, hidden = false;
  let items = load();

  function F() { return global.FNChart; }
  function ready() { const f = F(); return f && f.chart && f.series && f.candles.length; }

  function load() {
    try {
      const a = JSON.parse(localStorage.getItem(KEY) || "[]");
      return Array.isArray(a) ? a.slice(-MAX_ITEMS) : [];
    } catch (_) { return []; }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(items.slice(-MAX_ITEMS))); } catch (_) {}
  }

  // LWC v4 only maps integer logical indexes; interpolate linearly for sub-bar precision.
  function lToX(l) {
    const ts = F().chart.timeScale();
    const x0 = ts.logicalToCoordinate(0), x1 = ts.logicalToCoordinate(1);
    return x0 == null || x1 == null ? null : x0 + l * (x1 - x0);
  }
  function xToL(x) {
    const ts = F().chart.timeScale();
    const x0 = ts.logicalToCoordinate(0), x1 = ts.logicalToCoordinate(1);
    return x0 == null || x1 == null || x1 === x0 ? null : (x - x0) / (x1 - x0);
  }

  function step() { return (F().interval || 5) * 60; }

  function timeToX(t) {
    const bars = F().candles, n = bars.length;
    let logical;
    if (t <= bars[0].time) logical = (t - bars[0].time) / step();
    else if (t >= bars[n - 1].time) logical = n - 1 + (t - bars[n - 1].time) / step();
    else {
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (bars[m].time <= t) lo = m; else hi = m; }
      logical = lo + (t - bars[lo].time) / (bars[hi].time - bars[lo].time);
    }
    return lToX(logical);
  }

  function xToTime(x) {
    const bars = F().candles, n = bars.length;
    const l = xToL(x);
    if (l == null) return null;
    if (l <= 0) return bars[0].time + l * step();
    if (l >= n - 1) return bars[n - 1].time + (l - (n - 1)) * step();
    const i = Math.floor(l);
    return bars[i].time + (l - i) * (bars[i + 1].time - bars[i].time);
  }

  function toPoint(x, y) {
    let t = xToTime(x), p = F().series.coordinateToPrice(y);
    if (t == null || p == null) return null;
    if (magnet) {
      const ha = F().chartType === "ha" ? F().ha : null;
      const bars = ha && ha.length === F().candles.length ? ha : F().candles;
      const l = Math.round(xToL(x));
      const b = bars[Math.max(0, Math.min(bars.length - 1, l))];
      t = b.time;
      p = [b.open, b.high, b.low, b.close].reduce((a, v) => Math.abs(v - p) < Math.abs(a - p) ? v : a);
    }
    return { t, p: +Number(p).toFixed(2) };
  }

  function xy(pt) {
    const x = timeToX(pt.t), y = F().series.priceToCoordinate(pt.p);
    return x == null || y == null ? null : { x, y };
  }

  function size() {
    if (!cvs || !host) return;
    dpr = global.devicePixelRatio || 1;
    const w = host.clientWidth, h = host.clientHeight;
    if (cvs.width !== Math.round(w * dpr) || cvs.height !== Math.round(h * dpr)) {
      cvs.width = Math.round(w * dpr);
      cvs.height = Math.round(h * dpr);
      cvs.style.width = w + "px";
      cvs.style.height = h + "px";
    }
  }

  function paneWidth() {
    try { return F().chart.timeScale().width(); } catch (_) { return cvs.width / dpr; }
  }

  function label(text, x, y, bg) {
    ctx.font = "600 11px 'IBM Plex Mono', monospace";
    const w = ctx.measureText(text).width + 10;
    ctx.fillStyle = bg || COLOR;
    ctx.fillRect(x, y - 9, w, 18);
    ctx.fillStyle = "#fff";
    ctx.fillText(text, x + 5, y + 4);
    return w;
  }

  function dot(p) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = "#0B0E14";
    ctx.fill();
    ctx.stroke();
  }

  function fmt(n) { return Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  function drawItem(it, active) {
    const W = paneWidth(), H = cvs.height / dpr;
    const a = it.a && xy(it.a), b = it.b && xy(it.b);
    ctx.strokeStyle = it.color || COLOR;
    ctx.lineWidth = active ? 2 : 1.5;
    ctx.setLineDash([]);
    if (it.type === "hline") {
      const y = F().series.priceToCoordinate(it.a.p);
      if (y == null) return;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      label(fmt(it.a.p), W - 78, y);
      return;
    }
    if (it.type === "vline") {
      const x = timeToX(it.a.t);
      if (x == null) return;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      return;
    }
    if (!a || !b) return;
    if (it.type === "trend" || it.type === "ray") {
      let ex = b.x, ey = b.y;
      if (it.type === "ray" && (b.x !== a.x || b.y !== a.y)) {
        const k = 4000 / Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
        ex = a.x + (b.x - a.x) * k; ey = a.y + (b.y - a.y) * k;
      }
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(ex, ey); ctx.stroke();
      if (active) { dot(a); dot(b); }
    } else if (it.type === "rect") {
      ctx.fillStyle = "rgba(76,141,255,.12)";
      ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      if (active) { dot(a); dot(b); }
    } else if (it.type === "fib") {
      const x0 = Math.min(a.x, b.x), x1 = Math.max(Math.max(a.x, b.x), W - 90);
      const cols = ["#8B93A7", "#FF3B4A", "#FF9F43", "#00C853", "#4C8DFF", "#C9B8F0", "#8B93A7"];
      FIB.forEach((lv, i) => {
        const price = it.b.p + (it.a.p - it.b.p) * lv;
        const y = F().series.priceToCoordinate(price);
        if (y == null) return;
        ctx.strokeStyle = cols[i];
        ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
        ctx.font = "600 10px 'IBM Plex Mono', monospace";
        ctx.fillStyle = cols[i];
        ctx.fillText(`${lv} (${fmt(price)})`, x0 + 4, y - 3);
      });
      ctx.strokeStyle = "rgba(139,147,167,.5)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    } else if (it.type === "measure") {
      const up = it.b.p >= it.a.p;
      const bg = up ? "rgba(0,200,83,.16)" : "rgba(255,59,74,.16)";
      ctx.fillStyle = bg;
      ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      const d = it.b.p - it.a.p, pct = d / it.a.p * 100;
      const bars = Math.round((it.b.t - it.a.t) / step());
      const txt = `${d >= 0 ? "+" : ""}${fmt(d)} (${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%) · ${bars} bars`;
      ctx.font = "600 11px 'IBM Plex Mono', monospace";
      const tw = ctx.measureText(txt).width + 10;
      label(txt, (a.x + b.x) / 2 - tw / 2, up ? Math.min(a.y, b.y) - 14 : Math.max(a.y, b.y) + 14, up ? "#00A646" : "#D92F3D");
    }
  }

  function render() {
    if (!cvs) return;
    size();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cvs.width, cvs.height);
    if (!ready()) return;
    if (!hidden) items.forEach(it => drawItem(it, it.id === selId));
    if (draft) drawItem(draft, true);
    if (tool !== "cursor" && hover) {
      ctx.strokeStyle = "rgba(139,147,167,.6)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(0, hover.y); ctx.lineTo(paneWidth(), hover.y);
      ctx.moveTo(hover.x, 0); ctx.lineTo(hover.x, cvs.height / dpr);
      ctx.stroke();
    }
  }

  function loop() {
    if (!document.hidden && (items.length || draft || tool !== "cursor")) render();
    requestAnimationFrame(loop);
  }

  function segDist(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0;
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }

  function hit(p) {
    if (hidden) return null;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.type === "hline") {
        const y = F().series.priceToCoordinate(it.a.p);
        if (y != null && Math.abs(p.y - y) < 6) return it;
        continue;
      }
      if (it.type === "vline") {
        const x = timeToX(it.a.t);
        if (x != null && Math.abs(p.x - x) < 6) return it;
        continue;
      }
      const a = xy(it.a), b = xy(it.b);
      if (!a || !b) continue;
      if (it.type === "trend" && segDist(p, a, b) < 6) return it;
      if (it.type === "ray") {
        const k = 4000 / Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
        if (segDist(p, a, { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }) < 6) return it;
      }
      if (it.type === "fib") {
        const W = paneWidth();
        const x0 = Math.min(a.x, b.x) - 4, x1 = Math.max(Math.max(a.x, b.x), W - 90) + 4;
        if (p.x < x0 || p.x > x1) continue;
        const inAnchors = p.x <= Math.max(a.x, b.x) + 4 && p.y >= Math.min(a.y, b.y) - 4 && p.y <= Math.max(a.y, b.y) + 4;
        // Past the anchors only the level lines themselves are clickable.
        const onLevel = FIB.some(lv => {
          const y = F().series.priceToCoordinate(it.b.p + (it.a.p - it.b.p) * lv);
          return y != null && Math.abs(p.y - y) < 6;
        });
        if (inAnchors || onLevel) return it;
        continue;
      }
      if (it.type === "rect" || it.type === "measure") {
        const x0 = Math.min(a.x, b.x) - 4, x1 = Math.max(a.x, b.x) + 4;
        const y0 = Math.min(a.y, b.y) - 4, y1 = Math.max(a.y, b.y) + 4;
        if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) return it;
      }
    }
    return null;
  }

  function setTool(t) {
    tool = t || "cursor";
    draft = null;
    if (cvs) cvs.classList.toggle("drawing", tool !== "cursor");
    document.querySelectorAll("#drawBar [data-draw]").forEach(b => b.classList.toggle("on", b.dataset.draw === tool));
    render();
  }

  function commit(it) {
    it.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    items.push(it);
    if (items.length > MAX_ITEMS) items.shift();
    selId = it.id;
    save();
    setTool("cursor");
  }

  function localXY(e) {
    const r = cvs.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onDown(e) {
    if (tool === "cursor" || !ready()) return;
    e.preventDefault();
    const pt = toPoint(...Object.values(localXY(e)));
    if (!pt) return;
    if (!TWO_POINT.has(tool)) { commit({ type: tool, a: pt }); return; }
    if (!draft) { draft = { type: tool, a: pt, b: pt, downAt: Date.now() }; return; }
    draft.b = pt;
    const { downAt, ...it } = draft;
    draft = null;
    commit(it);
  }

  function onMove(e) {
    if (!ready()) return;
    hover = localXY(e);
    if (draft) { const pt = toPoint(hover.x, hover.y); if (pt) draft.b = pt; }
  }

  function onUp(e) {
    if (!draft || Date.now() - draft.downAt < 250) return;
    const pt = toPoint(...Object.values(localXY(e)));
    const a = xy(draft.a), b = pt && xy(pt);
    if (!a || !b || Math.hypot(b.x - a.x, b.y - a.y) < 6) return;
    const { downAt, ...it } = draft;
    it.b = pt;
    draft = null;
    commit(it);
  }

  function removeSelected() {
    if (!selId || hidden) return false;
    items = items.filter(i => i.id !== selId);
    selId = null;
    save();
    render();
    return true;
  }

  function clearAll() {
    if (!items.length) return;
    if (!confirm("Saari drawings hata dein?")) return;
    items = [];
    selId = null;
    save();
    render();
  }

  function init() {
    host = document.getElementById("chartHost");
    const bar = document.getElementById("drawBar");
    if (!host || !bar || cvs) return;
    cvs = document.createElement("canvas");
    cvs.className = "draw-layer";
    host.appendChild(cvs);
    ctx = cvs.getContext("2d");
    cvs.addEventListener("pointerdown", onDown);
    cvs.addEventListener("pointermove", onMove);
    cvs.addEventListener("pointerup", onUp);
    cvs.addEventListener("pointerleave", () => { hover = null; });

    bar.addEventListener("click", e => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.draw) setTool(b.dataset.draw === tool ? "cursor" : b.dataset.draw);
      else if (b.dataset.act === "magnet") { magnet = !magnet; b.classList.toggle("on", magnet); }
      else if (b.dataset.act === "hide") { hidden = !hidden; if (hidden) selId = null; b.classList.toggle("on", hidden); render(); }
      else if (b.dataset.act === "clear") clearAll();
    });

    const waitChart = setInterval(() => {
      if (!F() || !F().chart) return;
      clearInterval(waitChart);
      F().chart.subscribeClick(param => {
        if (tool !== "cursor" || !param.point || !ready()) return;
        const it = hit(param.point);
        selId = it ? it.id : null;
        render();
      });
      F().chart.timeScale().subscribeVisibleLogicalRangeChange(render);
      F().chart.subscribeCrosshairMove(render);
    }, 200);

    document.addEventListener("keydown", e => {
      const tag = (e.target?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable) return;
      if (e.key === "Escape") { if (draft || tool !== "cursor") setTool("cursor"); else if (selId) { selId = null; render(); } return; }
      if ((e.key === "Delete" || e.key === "Backspace") && removeSelected()) { e.preventDefault(); return; }
      if (!e.altKey) return;
      const map = { KeyT: "trend", KeyH: "hline", KeyV: "vline", KeyF: "fib", KeyR: "rect", KeyM: "measure" };
      const t = map[e.code];
      if (t) { e.preventDefault(); setTool(t); }
    });

    requestAnimationFrame(loop);
  }

  global.FNDraw = { init, setTool, render };
})(window);
