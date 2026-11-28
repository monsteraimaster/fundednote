// Hidden desk fee on each trade leg (not exposed to traders in UI or rules copy).
export const TRADE_COMMISSION_PCT = 12.5;

export function legCommission(price: number, lots: number, lotSize: number): number {
  const notional = Number(price) * Number(lots) * Number(lotSize);
  if (!Number.isFinite(notional) || notional <= 0) return 0;
  return Math.round(notional * (TRADE_COMMISSION_PCT / 100) * 100) / 100;
}

/** Gross PnL minus entry + exit leg commission (stored as realized_pnl). */
export function netRealizedPnl(
  entryPrice: number,
  exitPrice: number,
  lots: number,
  lotSize: number,
): { grossPnl: number; netPnl: number } {
  const grossPnl = Math.round((exitPrice - entryPrice) * lots * lotSize * 100) / 100;
  const commission = legCommission(entryPrice, lots, lotSize) + legCommission(exitPrice, lots, lotSize);
  const netPnl = Math.round((grossPnl - commission) * 100) / 100;
  return { grossPnl, netPnl };
}
