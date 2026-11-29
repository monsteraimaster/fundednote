export const esc = (v) => String(v ?? "").replace(/[&<>"'`]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" }[c]));
export const clip = (v, n) => String(v ?? "").trim().slice(0, n);
export const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
export const inr = (n) => (n == null || !Number.isFinite(Number(n))) ? "—" : "₹" + Math.round(Number(n)).toLocaleString("en-IN");
export const inrShort = (n) => { n = Number(n); if (!Number.isFinite(n)) return "—"; if (n >= 1e7) return "₹" + +(n / 1e7).toFixed(2) + " crore"; if (n >= 1e5) return "₹" + +(n / 1e5).toFixed(2) + " lakh"; return inr(n); };
export const safeUrl = (u) => /^https:\/\/[^\s"'<>]+$/.test(String(u || "")) ? String(u) : "#";
export const uid = () => (globalThis.crypto?.randomUUID?.() || "id-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
export const slugify = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
