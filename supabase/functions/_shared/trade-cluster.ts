import { netRealizedPnl } from "./trade-commission.ts";

// ============================================================
// Copy / news trading cluster guard
// ≥3 distinct traders buy OR sell same instrument within WINDOW
// → all live accounts in that cluster are FAILED with clear reason
// ============================================================

type AdminClient = {
  from: (table: string) => any;
};

const CLUSTER_WINDOW_MS = 20_000;
const MIN_DISTINCT_TRADERS = 3;

export const CLUSTER_FAIL_REASON =
  "FAILED — Copy / news trading detected: 3+ traders ne same instrument pe same time pe buy/sell execute kiya. Ye rulebook se totally banned hai (traders safe rahein). Appeal: support@fundednote.in (48h).";

export type ClusterFailResult = {
  triggered: boolean;
  failed_account_ids: string[];
  trader_count: number;
  reason: string | null;
  self_failed: boolean;
};

/**
 * After a filled buy/sell order: if ≥3 different users traded the same
 * instrument + side within the last 20s, fail every live account in that set.
 */
export async function checkAndFailTradeCluster(
  admin: AdminClient,
  opts: {
    accountId: string;
    instrumentId: string;
    side: "buy" | "sell";
    filledAt?: string;
  },
): Promise<ClusterFailResult> {
  const empty: ClusterFailResult = {
    triggered: false,
    failed_account_ids: [],
    trader_count: 0,
    reason: null,
    self_failed: false,
  };

  try {
    const filledAtMs = opts.filledAt ? new Date(opts.filledAt).getTime() : Date.now();
    const sinceIso = new Date(filledAtMs - CLUSTER_WINDOW_MS).toISOString();
    const untilIso = new Date(filledAtMs + 1_000).toISOString();

    const { data: orders, error } = await admin
      .from("orders")
      .select("id, account_id, filled_at")
      .eq("instrument_id", opts.instrumentId)
      .eq("side", opts.side)
      .eq("status", "filled")
      .gte("filled_at", sinceIso)
      .lte("filled_at", untilIso)
      .limit(100);

    if (error || !orders?.length) {
      if (error) console.error("trade-cluster query", error);
      return empty;
    }

    const accountIds = [...new Set(orders.map((o: { account_id: string }) => o.account_id).filter(Boolean))];
    const { data: accounts, error: aErr } = await admin
      .from("accounts")
      .select("id, user_id, status, balance, level")
      .in("id", accountIds);
    if (aErr || !accounts?.length) {
      if (aErr) console.error("trade-cluster accounts", aErr);
      return empty;
    }

    const acctById = new Map(accounts.map((a: { id: string }) => [a.id, a]));
    const traders = new Set<string>();
    const liveByUser = new Map<string, { id: string; user_id: string; status: string; balance: number; level: number }>();

    for (const o of orders) {
      const acct = acctById.get(o.account_id);
      if (!acct?.user_id) continue;
      const uid = String(acct.user_id);
      traders.add(uid);
      const st = String(acct.status || "").toLowerCase();
      if (st === "active" || st === "funded") {
        liveByUser.set(uid, acct);
      }
    }

    const traderCount = traders.size;
    if (traderCount < MIN_DISTINCT_TRADERS) {
      return { ...empty, trader_count: traderCount };
    }

    const toFail = [...liveByUser.values()];
    if (!toFail.length) {
      return { ...empty, trader_count: traderCount, triggered: true, reason: CLUSTER_FAIL_REASON };
    }

    const failedIds: string[] = [];
    for (const a of toFail) {
      const ok = await failAccountForCluster(admin, a, {
        instrument_id: opts.instrumentId,
        side: opts.side,
        trader_count: traderCount,
        window_ms: CLUSTER_WINDOW_MS,
        trigger_account_id: opts.accountId,
      });
      if (ok) failedIds.push(String(a.id));
    }

    return {
      triggered: true,
      failed_account_ids: failedIds,
      trader_count: traderCount,
      reason: CLUSTER_FAIL_REASON,
      self_failed: failedIds.includes(opts.accountId),
    };
  } catch (e) {
    console.error("trade-cluster", e);
    return empty;
  }
}

async function failAccountForCluster(
  admin: AdminClient,
  acct: { id: string; user_id: string; status: string; balance: number; level: number },
  evidence: Record<string, unknown>,
): Promise<boolean> {
  const { data: fresh } = await admin.from("accounts")
    .select("id, user_id, status, balance, level")
    .eq("id", acct.id)
    .maybeSingle();
  if (!fresh) return false;
  const st = String(fresh.status || "").toLowerCase();
  if (st !== "active" && st !== "funded") return false;

  const { data: cfg } = await admin.from("level_config")
    .select("lot_size").eq("level", fresh.level).maybeSingle();
  const LOT_SIZE = Number(cfg?.lot_size || 65);
  let balance = Number(fresh.balance || 0);

  const { data: opens } = await admin.from("positions")
    .select("id, instrument_id, avg_entry, lots")
    .eq("account_id", acct.id)
    .eq("is_open", true);

  for (const pos of opens ?? []) {
    const { data: px } = await admin.from("live_prices")
      .select("ltp").eq("instrument_id", pos.instrument_id).maybeSingle();
    const exitPrice = px?.ltp != null ? Number(px.ltp) : Number(pos.avg_entry);
    const { netPnl: pnl } = netRealizedPnl(
      Number(pos.avg_entry),
      exitPrice,
      Number(pos.lots),
      LOT_SIZE,
    );
    balance = Math.round((balance + pnl) * 100) / 100;
    await admin.from("positions").update({
      is_open: false,
      exit_price: exitPrice,
      realized_pnl: pnl,
      exit_reason: "copy_news_cluster",
      closed_at: new Date().toISOString(),
    }).eq("id", pos.id);
  }

  const reasonShort = CLUSTER_FAIL_REASON.slice(0, 240);
  await admin.from("accounts").update({
    status: "failed",
    balance,
    equity: balance,
    result_reason: reasonShort,
  }).eq("id", acct.id);

  await admin.from("audit_log").insert({
    account_id: acct.id,
    event: "account_failed",
    detail: {
      reason: CLUSTER_FAIL_REASON,
      rule: "copy_news_cluster",
      ...evidence,
    },
  });

  try {
    const { data: existing } = await admin.from("flags")
      .select("id")
      .eq("account_id", acct.id)
      .eq("type", "copy_trading")
      .eq("status", "open")
      .limit(1)
      .maybeSingle();
    if (!existing) {
      await admin.from("flags").insert({
        user_id: fresh.user_id,
        account_id: acct.id,
        type: "copy_trading",
        status: "open",
        evidence: { ...evidence, reason: CLUSTER_FAIL_REASON },
      });
    }
  } catch (flagErr) {
    console.error("copy_trading flag", flagErr);
  }

  return true;
}
