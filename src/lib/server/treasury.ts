import "server-only";
import { HEDERA_NETWORKS } from "@/lib/networks";
import { readServerConfig } from "@/lib/server/config";
import {
  ALL_MEMBERS,
  StoreError,
  WRITERS,
  requireRole,
  toRecord,
  transaction,
  type Database,
} from "@/lib/server/db";
import { auditRecordHash } from "@/lib/server/store";
import { clearWorldModelCache } from "@/lib/server/world-model";
import { fetchHederaAccountTransactions, inspectHederaAccount, type HederaTransactionFeed } from "@/lib/wallets/hedera-mirror";
import { inspectUnichainAccount } from "@/lib/wallets/unichain-rpc";
import type {
  AgentEventRecord,
  AuditRecord,
  CapitalAllocationRecord,
  FinancialPolicyRecord,
  NetworkId,
  ObjectiveRecord,
  ObligationRecord,
  TreasuryAssetObservation,
  TreasurySummary,
  WalletRecord,
  WorkspaceRecord,
} from "@/types/finance";

type Row = Record<string, unknown>;
const ZERO = BigInt(0);
const SNAPSHOT_MAX_AGE_MS = 5 * 60_000;

function formatScaledDecimal(units: bigint, decimals: number): string {
  const factor = BigInt(10) ** BigInt(decimals);
  const whole = units / factor;
  const frac = (units % factor).toString().padStart(decimals, "0");
  return `${whole.toString()}.${frac}`;
}

function isUsdcAsset(network: NetworkId, assetId: string): boolean {
  if (network === "hedera-testnet") return assetId === HEDERA_NETWORKS.testnet.usdcAsset.identifier;
  if (network === "hedera-mainnet") return assetId === HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
  return assetId === "0x31d0220469e10c4e71834a79b1f276d740d3768f" || assetId === "0x078d782b760474a361dda0af3839290b0ef57ad6";
}

interface PendingSnapshot {
  walletId: string;
  network: NetworkId;
  assetId: string;
  amount: string;
  valuationUsd: string | null;
  source: "mirror_node" | "rpc";
  observedAt: string;
  detail: Record<string, unknown>;
}

/**
 * Queries authoritative Hedera Mirror Node / Unichain RPC endpoints outside SQL transactions,
 * persists genuine point-in-time asset snapshots (never client balances or fabricated zeros),
 * and returns the refreshed financial summary.
 */
export async function refreshWorkspaceBalances(
  db: Database,
  userId: string,
  workspaceId: string,
  options?: { networks?: string[] }
): Promise<{ summary: TreasurySummary; snapshotsRecorded: number; observationErrors: string[]; unavailableNetworks: NetworkId[] }> {
  const allWallets = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const { rows } = await tx.query<Row>(
      "select * from wallets where workspace_id = $1 and disabled_at is null order by created_at",
      [workspaceId]
    );
    return rows.map((r) => toRecord<WalletRecord>(r));
  });

  // Only transport/provider errors (not missing accounts) count as an unavailable network.
  // Monitoring passes the policy's approved network families; unapproved networks are never queried.
  const wallets = allWallets.filter((w) => !options?.networks || options.networks.includes(w.network.split("-")[0]));
  const cfg = readServerConfig();
  const pending: PendingSnapshot[] = [];
  const observationErrors: string[] = [];
  const unavailable = new Set<NetworkId>();

  await Promise.all(
    wallets.map(async (wallet) => {
      if (wallet.environment === "demo") {
        observationErrors.push(`Wallet ${wallet.address} is in demo environment; live queries skipped.`);
        return;
      }
      if (wallet.network.startsWith("hedera-")) {
        const hEnv = wallet.network === "hedera-mainnet" ? "mainnet" : "testnet";
        const mirrorUrl =
          hEnv === cfg.hedera.network
            ? cfg.hedera.mirrorUrl
            : HEDERA_NETWORKS[hEnv].rpcOrMirrorUrl;
        const insp = await inspectHederaAccount(wallet.address, hEnv, {
          mirrorUrlOverride: mirrorUrl,
          forceFresh: true,
        });
        if (insp.status !== "ready") {
          if (insp.status === "error") unavailable.add(wallet.network);
          observationErrors.push(insp.error ?? `Hedera inspection unavailable for ${wallet.address}.`);
          return;
        }
        const observedAt = insp.fetchedAt ?? new Date().toISOString();
        const hbarTinybars = insp.hbarTinybars;
        if (hbarTinybars && /^\d+$/.test(hbarTinybars)) {
          pending.push({
            walletId: wallet.id,
            network: wallet.network,
            assetId: "HBAR",
            amount: hbarTinybars,
            valuationUsd: null,
            source: "mirror_node",
            observedAt,
            detail: { tokenAssociated: true, associatedTokenCount: insp.associatedTokenCount },
          });
        }
        const usdcBaseUnits = insp.usdcBaseUnits;
        if (usdcBaseUnits && /^\d+$/.test(usdcBaseUnits)) {
          const usdcId = HEDERA_NETWORKS[hEnv].usdcAsset.identifier;
          pending.push({
            walletId: wallet.id,
            network: wallet.network,
            assetId: usdcId,
            amount: usdcBaseUnits,
            valuationUsd: formatScaledDecimal(BigInt(usdcBaseUnits), 6),
            source: "mirror_node",
            observedAt,
            detail: { tokenAssociated: insp.usdcAssociated },
          });
        }
        return;
      }

      const uEnv = wallet.network === "unichain-mainnet" ? "unichain-mainnet" : "unichain-sepolia";
      const rpcUrl = uEnv === cfg.unichain.network ? cfg.unichain.rpcUrl : undefined;
      const insp = await inspectUnichainAccount(wallet.address, uEnv, rpcUrl);
      if (insp.status !== "ready") {
        if (insp.status === "error") unavailable.add(wallet.network);
        observationErrors.push(insp.error ?? `Unichain RPC inspection unavailable for ${wallet.address}.`);
        return;
      }
      const observedAt = insp.fetchedAt ?? new Date().toISOString();
      if (insp.nativeWei && /^\d+$/.test(insp.nativeWei)) {
        pending.push({
          walletId: wallet.id,
          network: wallet.network,
          assetId: "ETH",
          amount: insp.nativeWei,
          valuationUsd: null,
          source: "rpc",
          observedAt,
          detail: { tokenAssociated: true },
        });
      }
      if (insp.usdcBaseUnits && /^\d+$/.test(insp.usdcBaseUnits)) {
        const usdcId =
          uEnv === "unichain-mainnet"
            ? "0x078d782b760474a361dda0af3839290b0ef57ad6"
            : "0x31d0220469e10c4e71834a79b1f276d740d3768f";
        pending.push({
          walletId: wallet.id,
          network: wallet.network,
          assetId: usdcId,
          amount: insp.usdcBaseUnits,
          valuationUsd: formatScaledDecimal(BigInt(insp.usdcBaseUnits), 6),
          source: "rpc",
          observedAt,
          detail: { tokenAssociated: true },
        });
      }
    })
  );

  if (pending.length > 0 || observationErrors.length > 0) {
    await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, workspaceId, WRITERS);
      for (const snap of pending) {
        await tx.query(
          `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, valuation_usd, source, observed_at, detail)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
          [workspaceId, snap.walletId, snap.network, snap.assetId, snap.amount, snap.valuationUsd, snap.source, snap.observedAt, JSON.stringify(snap.detail ?? {})]
        );
      }
      await tx.query(
        `insert into agent_events (workspace_id, stage, event_type, detail) values ($1, 'anticipate', $2, $3)`,
        [
          workspaceId,
          observationErrors.length > 0 && pending.length === 0 ? "balance_observation_failed" : "balance_observation_recorded",
          JSON.stringify({ snapshotsRecorded: pending.length, observationErrors }),
        ]
      );
      if (pending.length > 0) {
        await tx.query("select 1 from workspaces where id = $1 for update", [workspaceId]);
        const last = (await tx.query<Row>(
          "select sequence, record_hash from audit_records where workspace_id = $1 order by sequence desc limit 1",
          [workspaceId]
        )).rows[0];
        const fields = {
          workspaceId,
          sequence: (BigInt((last?.sequence as string | undefined) ?? 0) + BigInt(1)).toString(),
          objectiveId: null,
          recordType: "financial_state_snapshot" as const,
          payload: {
            snapshots: pending.map((s) => ({
              walletId: s.walletId,
              network: s.network,
              assetId: s.assetId,
              amount: s.amount,
              source: s.source,
              observedAt: s.observedAt,
            })),
          },
          previousHash: (last?.record_hash as string | undefined) ?? null,
          createdAt: new Date().toISOString(),
        };
        await tx.query(
          `insert into audit_records (workspace_id, sequence, objective_id, record_type, payload, previous_hash, record_hash, created_at)
           values ($1, $2, null, 'financial_state_snapshot', $3, $4, $5, $6)`,
          [workspaceId, fields.sequence, JSON.stringify(fields.payload), fields.previousHash, auditRecordHash(fields), fields.createdAt]
        );
      }
    });
  }

  if (pending.length > 0) {
    clearWorldModelCache(workspaceId);
  }
  const summary = await buildWorkspaceTreasurySummary(db, userId, workspaceId, { observationErrors });
  return { summary, snapshotsRecorded: pending.length, observationErrors, unavailableNetworks: [...unavailable] };
}

/**
 * Deterministic BigInt treasury summary from authoritative persisted records.
 * Never double counts allocations against obligations or inflates Hedera liquidity with Unichain assets.
 */
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function toJsonRecord<T>(row: Record<string, unknown>): T {
  return toRecord<T>(
    Object.fromEntries(
      Object.entries(row).map(([k, v]) => [
        k,
        typeof v === "string" && ISO_TS_RE.test(v) ? new Date(v).toISOString() : v,
      ])
    )
  );
}

export async function buildWorkspaceTreasurySummary(
  db: Database,
  userId: string,
  workspaceId: string,
  options?: { observationErrors?: string[]; nowMs?: number }
): Promise<TreasurySummary> {
  const evaluatedAtMs = options?.nowMs ?? Date.now();
  const evaluatedAt = new Date(evaluatedAtMs).toISOString();
  const observationErrors = options?.observationErrors ?? [];

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const bundleRow = (
      await tx.query<{
        workspace: Row | null;
        policy: Row | null;
        wallets: Row[];
        assets: Row[];
        snapshots: Row[];
        allocations: Row[];
        obligations: Row[];
        objectives: Row[];
      }>(
        `select
           (select to_jsonb(w) from workspaces w where w.id = $1) as workspace,
           (select to_jsonb(p) || jsonb_build_object(
              'max_per_operation_usdc', p.max_per_operation_usdc::text,
              'max_daily_spend_usdc', p.max_daily_spend_usdc::text,
              'max_capital_expenditure_usdc', p.max_capital_expenditure_usdc::text,
              'max_execution_cost_usdc', p.max_execution_cost_usdc::text,
              'max_intelligence_budget_usdc', p.max_intelligence_budget_usdc::text,
              'min_treasury_reserve_usdc', p.min_treasury_reserve_usdc::text
            ) from financial_policies p where p.workspace_id = $1 order by p.version desc limit 1) as policy,
           coalesce((select jsonb_agg(to_jsonb(wl) order by (wl.role = 'settlement') desc, wl.created_at asc) from wallets wl where wl.workspace_id = $1), '[]'::jsonb) as wallets,
           coalesce((select jsonb_agg(to_jsonb(a) order by a.network, a.symbol) from assets a), '[]'::jsonb) as assets,
           coalesce((select jsonb_agg(to_jsonb(s) || jsonb_build_object('amount', s.amount::text, 'valuation_usd', s.valuation_usd::text)) from (
             select distinct on (wallet_id, asset_id) * from asset_snapshots where workspace_id = $1 order by wallet_id, asset_id, observed_at desc
           ) s), '[]'::jsonb) as snapshots,
           coalesce((select jsonb_agg(to_jsonb(ca) || jsonb_build_object('amount', ca.amount::text) order by ca.created_at) from capital_allocations ca where ca.workspace_id = $1 and ca.state in ('reserved', 'committed', 'in_flight', 'finalized')), '[]'::jsonb) as allocations,
           coalesce((select jsonb_agg(to_jsonb(ob) || jsonb_build_object('amount', ob.amount::text) order by ob.deadline asc, ob.created_at desc) from obligations ob where ob.workspace_id = $1), '[]'::jsonb) as obligations,
           coalesce((select jsonb_agg(to_jsonb(oj) || jsonb_build_object(
              'target_amount', oj.target_amount::text,
              'max_execution_cost_usdc', oj.max_execution_cost_usdc::text,
              'max_intelligence_budget_usdc', oj.max_intelligence_budget_usdc::text,
              'max_capital_expenditure_usdc', oj.max_capital_expenditure_usdc::text,
              'min_treasury_reserve_usdc', oj.min_treasury_reserve_usdc::text
            ) order by oj.deadline asc, oj.created_at desc) from objectives oj where oj.workspace_id = $1), '[]'::jsonb) as objectives`,
        [workspaceId]
      )
    ).rows[0];

    if (!bundleRow?.workspace) throw new StoreError("not_found", "Workspace not found.");
    const workspace = toJsonRecord<WorkspaceRecord>(bundleRow.workspace);
    if (!bundleRow.policy) throw new StoreError("invalid", "Workspace financial policy missing.");
    const policy = toJsonRecord<FinancialPolicyRecord>(bundleRow.policy);
    const wallets = (bundleRow.wallets ?? []).map((r) => toJsonRecord<WalletRecord>(r));
    const assetRegistry = (bundleRow.assets ?? []).map((r) =>
      toJsonRecord<{ network: NetworkId; assetId: string; symbol: string; decimals: number }>(r)
    );
    const snapshots = (bundleRow.snapshots ?? []).map((r) =>
      toJsonRecord<{
        walletId: string;
        network: NetworkId;
        assetId: string;
        amount: string;
        valuationUsd: string | null;
        source: "mirror_node" | "rpc";
        observedAt: string;
        detail?: { tokenAssociated?: unknown } | null;
      }>(r)
    );
    const allocations = (bundleRow.allocations ?? []).map((r) => toJsonRecord<CapitalAllocationRecord>(r));
    const obligations = (bundleRow.obligations ?? []).map((r) => toJsonRecord<ObligationRecord>(r));
    const objectives = (bundleRow.objectives ?? []).map((r) => toJsonRecord<ObjectiveRecord>(r));

    const snapMap = new Map(snapshots.map((s) => [`${s.walletId}:${s.assetId}`, s]));
    const activeWallets = wallets.filter((w) => !w.disabledAt);
    const settlementAssetId =
      workspace.settlementAsset === "HBAR"
        ? "HBAR"
        : HEDERA_NETWORKS[workspace.settlementNetwork === "hedera-mainnet" ? "mainnet" : "testnet"].usdcAsset.identifier;
    const settlementDecimals = workspace.settlementAsset === "HBAR" ? 8 : 6;

    const assets: TreasuryAssetObservation[] = [];
    for (const wallet of activeWallets) {
      const netAssets = assetRegistry.filter((a) => a.network === wallet.network);
      for (const meta of netAssets) {
        const snap = snapMap.get(`${wallet.id}:${meta.assetId}`);
        const observedMs = snap ? Date.parse(snap.observedAt) : 0;
        const stale = Boolean(snap) && evaluatedAtMs - observedMs > SNAPSHOT_MAX_AGE_MS;
        const availability: TreasuryAssetObservation["availability"] = !snap ? "unavailable" : stale ? "stale" : "ready";

        const walletAssetAllocs = allocations.filter((a) => a.walletId === wallet.id && a.assetId === meta.assetId);
        let resAmt = ZERO;
        let commAmt = ZERO;
        let infAmt = ZERO;
        let finAfterAmt = ZERO;
        for (const alloc of walletAssetAllocs) {
          const amt = BigInt(alloc.amount);
          if (alloc.state === "reserved") resAmt += amt;
          else if (alloc.state === "committed") commAmt += amt;
          else if (alloc.state === "in_flight") infAmt += amt;
          else if (alloc.state === "finalized" && snap && Date.parse(alloc.updatedAt) >= observedMs) finAfterAmt += amt;
        }
        const heldTotal = resAmt + commAmt + infAmt + finAfterAmt;
        const rawAmt = snap ? BigInt(snap.amount) : null;
        const availAmt = rawAmt === null ? null : (rawAmt > heldTotal ? rawAmt - heldTotal : ZERO);

        const valuationUsd =
          snap && isUsdcAsset(wallet.network, meta.assetId)
            ? formatScaledDecimal(BigInt(snap.amount), 6)
            : snap?.valuationUsd ?? null;

        assets.push({
          walletId: wallet.id,
          walletAddress: wallet.address,
          walletRole: wallet.role,
          network: wallet.network,
          assetId: meta.assetId,
          symbol: meta.symbol,
          decimals: meta.decimals,
          amount: snap?.amount ?? null,
          valuationUsd,
          valuationBasis: isUsdcAsset(wallet.network, meta.assetId) ? "usdc_par" : "unpriced",
          source: snap?.source ?? null,
          observedAt: snap?.observedAt ?? null,
          stale,
          availability,
          tokenAssociated:
            snap && typeof snap.detail?.tokenAssociated === "boolean"
              ? snap.detail.tokenAssociated
              : null,
          reservedAmount: resAmt.toString(),
          committedAmount: commAmt.toString(),
          inFlightAmount: infAmt.toString(),
          finalizedAfterObservationAmount: finAfterAmt.toString(),
          availableAmount: availAmt === null ? null : availAmt.toString(),
        });
      }
    }

    // Aggregate USD valuation strictly across USDC (or explicitly priced) observations without cross-chain settlement inflation
    let totalUsdMicro = ZERO;
    let externalUsdMicro = ZERO;
    let anyValuation = false;
    let valuationPartial = false;

    let observedSettlement = ZERO;
    let missingSettlementObs = false;
    let settlementStale = false;
    let activeHederaSettWallets = 0;

    let allocReservedSett = ZERO;
    let allocCommittedSett = ZERO;
    let allocInFlightSett = ZERO;
    let allocFinalizedSett = ZERO;

    for (const obs of assets) {
      if (obs.amount !== null && BigInt(obs.amount) > ZERO && obs.valuationUsd === null) {
        valuationPartial = true;
      }
      if (obs.amount !== null && isUsdcAsset(obs.network, obs.assetId)) {
        const amt = BigInt(obs.amount);
        totalUsdMicro += amt;
        anyValuation = true;
        if (obs.network.startsWith("unichain-")) externalUsdMicro += amt;
      }

      if (obs.network === workspace.settlementNetwork && obs.assetId === settlementAssetId && obs.walletRole !== "read_only") {
        activeHederaSettWallets += 1;
        if (obs.amount === null) missingSettlementObs = true;
        else observedSettlement += BigInt(obs.amount);
        if (obs.stale) settlementStale = true;
        allocReservedSett += BigInt(obs.reservedAmount);
        allocCommittedSett += BigInt(obs.committedAmount);
        allocInFlightSett += BigInt(obs.inFlightAmount);
        allocFinalizedSett += BigInt(obs.finalizedAfterObservationAmount);
      }
    }

    const activeObligations = obligations.filter((o) => o.status === "active" && o.assetId === settlementAssetId);
    const outstandingObligationsTotal = activeObligations.reduce((s, o) => s + BigInt(o.amount), ZERO);

    // Avoid double-counting obligations that already have capital allocations tied to obligationId
    const backedByObligation = new Map<string, bigint>();
    for (const a of allocations) {
      if (a.obligationId && (a.state === "reserved" || a.state === "committed" || a.state === "in_flight")) {
        backedByObligation.set(a.obligationId, (backedByObligation.get(a.obligationId) ?? ZERO) + BigInt(a.amount));
      }
    }
    const unbackedObligationsNeed = activeObligations.reduce((sum, o) => {
      const need = BigInt(o.amount);
      const alreadyBacked = backedByObligation.get(o.id) ?? ZERO;
      return sum + (need > alreadyBacked ? need - alreadyBacked : ZERO);
    }, ZERO);

    const observedOrNull = activeHederaSettWallets === 0 || missingSettlementObs ? null : observedSettlement;
    let reservedCapital = allocReservedSett;
    let availableSettlementLiquidity: bigint | null = null;
    let projectedShortfall: bigint | null = null;

    if (observedOrNull !== null) {
      const freeAfterHeld = observedOrNull - allocCommittedSett - allocInFlightSett - allocFinalizedSett - allocReservedSett;
      const clampedFree = freeAfterHeld > ZERO ? freeAfterHeld : ZERO;
      const plannedReserve = clampedFree < unbackedObligationsNeed ? clampedFree : unbackedObligationsNeed;
      reservedCapital = allocReservedSett + plannedReserve;
      availableSettlementLiquidity = clampedFree - plannedReserve;
      projectedShortfall =
        unbackedObligationsNeed > clampedFree ? unbackedObligationsNeed - clampedFree : ZERO;
    }

    const objectiveShortfalls: Record<string, string | null> = {};
    for (const obj of objectives) {
      if (["completed", "failed", "cancelled"].includes(obj.status)) {
        objectiveShortfalls[obj.id] = "0";
        continue;
      }
      if (obj.assetId === settlementAssetId && availableSettlementLiquidity !== null) {
        const target = BigInt(obj.targetAmount);
        const interp = (obj.constraints as Record<string, unknown> | undefined)?.amountInterpretation;
        if (interp === "additional_amount") {
          objectiveShortfalls[obj.id] = target.toString();
        } else {
          // For target total balance, account for available liquidity (+ already reserved for THIS objective)
          const objBacked = allocations
            .filter((a) => a.objectiveId === obj.id && ["reserved", "committed", "in_flight"].includes(a.state))
            .reduce((s, a) => s + BigInt(a.amount), ZERO);
          const effectiveAvailable = availableSettlementLiquidity + objBacked;
          objectiveShortfalls[obj.id] = (target > effectiveAvailable ? target - effectiveAvailable : ZERO).toString();
        }
      } else {
        objectiveShortfalls[obj.id] = null;
      }
    }

    const readyCount = assets.filter((a) => a.availability === "ready").length;
    const staleCount = assets.filter((a) => a.availability === "stale").length;
    const observationStatus: TreasurySummary["calculationInputs"]["observationStatus"] =
      assets.length === 0 || (readyCount === 0 && staleCount === 0)
        ? "unavailable"
        : settlementStale || (staleCount > 0 && readyCount === 0)
          ? "stale"
          : missingSettlementObs || staleCount > 0 || observationErrors.length > 0
            ? "partial"
            : "ready";

    return {
      workspace,
      policy,
      wallets,
      assets,
      obligations,
      objectives,
      allocations,
      calculationInputs: {
        snapshotMaxAgeMinutes: SNAPSHOT_MAX_AGE_MS / 60_000,
        evaluatedAt,
        policyVersion: policy.version,
        settlementAssetId,
        settlementDecimals,
        observationStatus,
        observationErrors,
      },
      metrics: {
        totalValuationUsd: anyValuation ? formatScaledDecimal(totalUsdMicro, 6) : null,
        valuationPartial,
        observedSettlementBalance: observedOrNull === null ? null : observedOrNull.toString(),
        settlementBalanceStale: settlementStale,
        reservedCapital: reservedCapital.toString(),
        committedCapital: allocCommittedSett.toString(),
        inFlightCapital: allocInFlightSett.toString(),
        availableSettlementLiquidity: availableSettlementLiquidity === null ? null : availableSettlementLiquidity.toString(),
        outstandingObligationsTotal: outstandingObligationsTotal.toString(),
        projectedShortfall: projectedShortfall === null ? null : projectedShortfall.toString(),
        externalLiquidityUsd: formatScaledDecimal(externalUsdMicro, 6),
        objectiveShortfalls,
      },
    };
  });
}

export async function listWorkspaceActivity(
  db: Database,
  userId: string,
  workspaceId: string,
  opts?: { limit?: number; offset?: number; includeTransactions?: boolean }
) {
  const limit = opts?.limit ?? 50;
  const offset = opts?.offset ?? 0;

  const data = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const ws = toRecord<WorkspaceRecord>((await tx.query<Row>("select * from workspaces where id = $1", [workspaceId])).rows[0]);
    const events = (await tx.query<Row>(
      "select * from agent_events where workspace_id = $1 order by occurred_at desc limit $2 offset $3",
      [workspaceId, limit, offset]
    )).rows.map((r) => toRecord<AgentEventRecord>(r));

    const auditRecords = (await tx.query<Row>(
      "select * from audit_records where workspace_id = $1 order by sequence desc limit $2 offset $3",
      [workspaceId, limit, offset]
    )).rows.map((r) => toRecord<AuditRecord>(r));

    const policyHistory = (await tx.query<Row>(
      "select * from financial_policies where workspace_id = $1 order by version desc limit $2 offset $3",
      [workspaceId, limit, offset]
    )).rows.map((r) => toRecord<FinancialPolicyRecord>(r));

    return { ws, events, auditRecords, policyHistory };
  });

  let txFeed: HederaTransactionFeed | null = null;
  if (opts?.includeTransactions !== false && data.ws.environment !== "demo" && data.ws.settlementAccountId) {
    const cfg = readServerConfig();
    const hEnv = data.ws.environment === "mainnet" ? "mainnet" : "testnet";
    const mirrorUrl = hEnv === cfg.hedera.network ? cfg.hedera.mirrorUrl : HEDERA_NETWORKS[hEnv].rpcOrMirrorUrl;
    txFeed = await fetchHederaAccountTransactions(data.ws.settlementAccountId, hEnv, Math.min(limit, 25), mirrorUrl);
  }

  return {
    events: data.events,
    auditRecords: data.auditRecords,
    policyHistory: data.policyHistory,
    transactions: txFeed,
  };
}
