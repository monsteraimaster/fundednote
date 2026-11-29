const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const r2 = (v) => Math.round(v * 100) / 100;
export function emi({ principal, annualRatePct, months }) {
  const P = n(principal), m = Math.floor(n(months)), r = n(annualRatePct) / 1200;
  if (P <= 0 || m <= 0 || r < 0) return null;
  const e = r === 0 ? P / m : (P * r * Math.pow(1 + r, m)) / (Math.pow(1 + r, m) - 1);
  return { emi: r2(e), totalPayment: r2(e * m), totalInterest: r2(e * m - P) };
}
export function breakEven({ fixedCosts, pricePerUnit, variableCostPerUnit }) {
  const F = n(fixedCosts), p = n(pricePerUnit), v = n(variableCostPerUnit);
  if (F < 0 || p <= 0 || v < 0) return null;
  const margin = p - v;
  if (margin <= 0) return { reachable: false, contributionMargin: r2(margin) };
  return { reachable: true, contributionMargin: r2(margin), units: Math.ceil(F / margin), revenue: r2(Math.ceil(F / margin) * p) };
}
export function runway({ cash, monthlyRevenue, monthlyExpenses }) {
  const c = n(cash), burn = n(monthlyExpenses) - n(monthlyRevenue);
  if (c < 0) return null;
  if (burn <= 0) return { netBurn: r2(burn), months: Infinity, profitable: true };
  return { netBurn: r2(burn), months: r2(c / burn), profitable: false };
}
export function unitEconomics({ cac, avgMonthlyRevenuePerCustomer, grossMarginPct, monthlyChurnPct }) {
  const c = n(cac), a = n(avgMonthlyRevenuePerCustomer), g = n(grossMarginPct) / 100, ch = n(monthlyChurnPct) / 100;
  if (a <= 0 || g <= 0 || ch <= 0 || ch > 1 || c < 0) return null;
  const ltv = (a * g) / ch, monthlyMargin = a * g;
  return { ltv: r2(ltv), ltvToCac: c > 0 ? r2(ltv / c) : null, paybackMonths: c > 0 ? r2(c / monthlyMargin) : 0, avgLifetimeMonths: r2(1 / ch) };
}
export function pricing({ cost, marginPct }) {
  const c = n(cost), m = n(marginPct);
  if (c <= 0 || m < 0 || m >= 100) return null;
  const price = c / (1 - m / 100);
  return { price: r2(price), profit: r2(price - c), markupPct: r2(((price - c) / c) * 100) };
}
