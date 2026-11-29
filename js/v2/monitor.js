// Error monitoring: captures uncaught errors and rejected promises into v2_error_log.
export function createMonitor({ store, getUserId = () => null, max = 10, location = globalThis.location } = {}) {
  const seen = new Set(); let sent = 0;
  async function report(message, context = {}) {
    const msg = String(message || "Unknown error").slice(0, 500);
    if (sent >= max || seen.has(msg)) return false;
    seen.add(msg); sent++;
    try { await store.upsert("v2_error_log", { user_id: getUserId(), message: msg, context: JSON.parse(JSON.stringify(context).slice(0, 3000) || "{}"), url: String(location?.pathname || "").slice(0, 300) + String(location?.hash || "").slice(0, 60) }); return true; }
    catch { return false; }
  }
  function install(target = globalThis) {
    target.addEventListener?.("error", (e) => report(e.message, { source: String(e.filename || "").slice(-120), line: e.lineno }));
    target.addEventListener?.("unhandledrejection", (e) => report(e.reason?.message || String(e.reason), { type: "unhandledrejection" }));
  }
  return { report, install, get count() { return sent; } };
}
