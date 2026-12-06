import "server-only";
import { randomUUID } from "node:crypto";
import { HEDERA_NETWORKS } from "@/lib/networks";
import { parseExactBaseUnits } from "@/lib/server/contracts";
import {
  ALL_MEMBERS,
  StoreError,
  WRITERS,
  requireRole,
  requireUuid,
  toRecord,
  transaction,
  type Database,
} from "@/lib/server/db";
import {
  exactAdd,
  resolveAssetIdentity,
  worldRevisionHash,
} from "@/lib/server/world-model-math";
import type {
  AuthorizationRecord,
  BaseUnits,
  CapitalAllocationRecord,
  CrossChainTransferRecord,
  ExecutionOperationRecord,
  FinancialEnvironment,
  FinancialPolicyRecord,
  MonitoringConditionRecord,
  NetworkId,
  ObjectiveRecord,
  ObligationRecord,
  WalletRecord,
  WorkspaceRecord,
} from "@/types/finance";
import type {
  AssetCapitalLedger,
  EpistemicState,
  FinancialStateSnapshot,
  FreshnessStatus,
  StateInconsistency,
} from "@/types/world-model";

type Row = Record<string, unknown>;

interface AssetRegistryRow {
  network: NetworkId;
  assetId: string;
  symbol: string;
  decimals: number;
}

interface AssetSnapshotRow {
  id: string;
  workspaceId: string;
  walletId: string;
  network: NetworkId;
  assetId: string;
  amount: string;
  valuationUsd: string | null;
  source: "mirror_node" | "rpc";
  observedAt: string;
  createdAt: string;
  detail?: unknown;
}

const ZERO = BigInt(0);
const DEFAULT_MAX_FRESHNESS_MS = 5 * 60_000;
const ALL_NETWORKS: NetworkId[] = [
  "hedera-testnet",
  "hedera-mainnet",
  "unichain-sepolia",
  "unichain-mainnet",
];
const SUBMITTED_OR_IN_FLIGHT_TRANSFER_STATUSES = new Set([
  "source_submitted",
  "source_confirmed",
  "in_flight",
  "destination_confirmed",
  "reconciliation_required",
]);

function normalizeAssetId(assetId: string): string {
  const trimmed = assetId.trim();
  return trimmed.toLowerCase().startsWith("0x") ? trimmed.toLowerCase() : trimmed;
}

function resolveSettlementAssetId(workspace: WorkspaceRecord): string {
  if (workspace.settlementAsset === "HBAR") return "HBAR";
  const env = workspace.settlementNetwork === "hedera-mainnet" ? "mainnet" : "testnet";
  return HEDERA_NETWORKS[env].usdcAsset.identifier;
}

function networkMatchesEnvironment(network: NetworkId, environment: FinancialEnvironment): boolean {
  if (environment === "demo") return false;
  if (environment === "mainnet") {
    return network === "hedera-mainnet" || network === "unichain-mainnet";
  }
  return network === "hedera-testnet" || network === "unichain-sepolia";
}

function extractSnapshotDetails(snapshot: AssetSnapshotRow | undefined): {
  tokenAssociated: boolean | null;
  allowances: Record<string, BaseUnits>;
  blockOrConsensusRef: string | null;
} {
  if (!snapshot || snapshot.detail === undefined || snapshot.detail === null) {
    return { tokenAssociated: null, allowances: {}, blockOrConsensusRef: null };
  }
  let rawDetail: unknown = snapshot.detail;
  if (typeof rawDetail === "string") {
    try {
      rawDetail = JSON.parse(rawDetail);
    } catch {
      return { tokenAssociated: null, allowances: {}, blockOrConsensusRef: null };
    }
  }
  if (typeof rawDetail !== "object" || rawDetail === null || Array.isArray(rawDetail)) {
    return { tokenAssociated: null, allowances: {}, blockOrConsensusRef: null };
  }
  const detail = rawDetail as Record<string, unknown>;
  const tokenAssociated = typeof detail.tokenAssociated === "boolean" ? detail.tokenAssociated : null;
  const blockOrConsensusRef =
    typeof detail.blockOrConsensusRef === "string" && detail.blockOrConsensusRef.trim()
      ? detail.blockOrConsensusRef.trim()
      : null;

  const allowances: Record<string, BaseUnits> = {};
  if (detail.allowances && typeof detail.allowances === "object" && !Array.isArray(detail.allowances)) {
    for (const [spender, rawAmt] of Object.entries(detail.allowances as Record<string, unknown>)) {
      if (typeof rawAmt === "string" || typeof rawAmt === "number" || typeof rawAmt === "bigint") {
        const clean = String(rawAmt).trim();
        if (/^\d+$/.test(clean)) {
          allowances[spender] = BigInt(clean).toString();
        }
      }
    }
  }
  return { tokenAssociated, allowances, blockOrConsensusRef };
}

function detectSnapshotConflict(group: AssetSnapshotRow[], maxFreshnessMs: number): AssetSnapshotRow | null {
  if (group.length < 2) return null;
  const latest = group[0];
  const latestMs = Date.parse(latest.observedAt);
  const latestAmount = BigInt(parseExactBaseUnits(latest.amount, "snapshot.amount", true));

  for (let i = 1; i < group.length; i++) {
    const candidate = group[i];
    const candidateAmount = BigInt(parseExactBaseUnits(candidate.amount, "snapshot.amount", true));
    if (candidateAmount === latestAmount) continue;

    const deltaMs = Math.abs(latestMs - Date.parse(candidate.observedAt));
    if (deltaMs === 0 || (candidate.source !== latest.source && deltaMs <= maxFreshnessMs)) {
      return candidate;
    }
  }
  return null;
}

function deriveNetworkAvailability(
  environment: FinancialEnvironment,
  ledgers: AssetCapitalLedger[],
  openConditions: MonitoringConditionRecord[],
  overrides?: Partial<Record<NetworkId, { status: "available" | "unavailable" | "unverified"; detail: string }>>
): Record<NetworkId, { status: "available" | "unavailable" | "unverified"; detail: string }> {
  const unavailableByNet = new Map<NetworkId, string>();
  for (const cond of openConditions) {
    if (cond.kind !== "network_unavailable") continue;
    const rawNet = String(cond.detail?.network ?? cond.subject) as NetworkId;
    if (ALL_NETWORKS.includes(rawNet) && !unavailableByNet.has(rawNet)) {
      const msg =
        typeof cond.detail?.message === "string" && cond.detail.message.trim()
          ? cond.detail.message
          : typeof cond.detail?.error === "string" && cond.detail.error.trim()
            ? cond.detail.error
            : "Network marked unavailable by monitoring.";
      unavailableByNet.set(rawNet, msg);
    }
  }

  const out = {} as Record<NetworkId, { status: "available" | "unavailable" | "unverified"; detail: string }>;
  for (const network of ALL_NETWORKS) {
    const override = overrides?.[network];
    if (override) {
      out[network] = { status: override.status, detail: override.detail };
      continue;
    }
    const monitorMsg = unavailableByNet.get(network);
    if (monitorMsg) {
      out[network] = { status: "unavailable", detail: monitorMsg };
      continue;
    }
    if (environment === "demo") {
      out[network] = { status: "unverified", detail: "Demo environment does not verify live network availability." };
      continue;
    }
    if (!networkMatchesEnvironment(network, environment)) {
      out[network] = { status: "unverified", detail: `Network ${network} does not match ${environment} environment.` };
      continue;
    }
    const hasFreshObservation = ledgers.some(
      (l) => l.asset.network === network && l.meta.freshness === "fresh" && l.meta.verified
    );
    out[network] = hasFreshObservation
      ? { status: "available", detail: "Verified via fresh persisted balance observation." }
      : { status: "unverified", detail: "No fresh persisted observation or monitoring failure recorded." };
  }
  return out;
}

/**
 * Builds an authoritative, epistemically honest FinancialStateSnapshot strictly from persisted DB records.
 * Never coerces missing observations to zero, never counts un-settled cross-chain transfers on destination,
 * and never holds DB transactions open during external RPC/Mirror calls.
 */
export async function buildFinancialStateSnapshot(
  db: Database,
  userId: string,
  workspaceId: string,
  options?: {
    objectiveId?: string;
    persistSnapshot?: boolean;
    nowIso?: string;
    maxFreshnessMs?: number;
    networkStatusOverrides?: Partial<
      Record<NetworkId, { status: "available" | "unavailable" | "unverified"; detail: string }>
    >;
  }
): Promise<FinancialStateSnapshot> {
  const cleanWorkspaceId = requireUuid(workspaceId, "workspace");
  const cleanObjectiveId = options?.objectiveId ? requireUuid(options.objectiveId, "objective") : null;

  const nowMs = options?.nowIso !== undefined ? Date.parse(options.nowIso) : Date.now();
  if (!Number.isFinite(nowMs)) {
    throw new StoreError("invalid", "nowIso must be a valid ISO timestamp.");
  }
  const capturedAt = new Date(nowMs).toISOString();

  const maxFreshnessMs = options?.maxFreshnessMs ?? DEFAULT_MAX_FRESHNESS_MS;
  if (!Number.isFinite(maxFreshnessMs) || maxFreshnessMs <= 0) {
    throw new StoreError("invalid", "maxFreshnessMs must be a positive number.");
  }

  return transaction(db, userId, async (tx) => {
    const requiredRoles = options?.persistSnapshot ? WRITERS : ALL_MEMBERS;
    await requireRole(tx, userId, cleanWorkspaceId, requiredRoles);

    const wsRow = (await tx.query<Row>("select * from workspaces where id = $1", [cleanWorkspaceId])).rows[0];
    if (!wsRow) throw new StoreError("not_found", "Workspace not found.");
    const workspace = toRecord<WorkspaceRecord>(wsRow);

    const policyRow = (
      await tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
        [cleanWorkspaceId]
      )
    ).rows[0];
    if (!policyRow) throw new StoreError("invalid", "Workspace financial policy missing.");
    const policy = toRecord<FinancialPolicyRecord>(policyRow);

    const wallets = (
      await tx.query<Row>(
        `select * from wallets
         where workspace_id = $1 and disabled_at is null
         order by (role = 'settlement') desc, created_at asc, id asc`,
        [cleanWorkspaceId]
      )
    ).rows.map((r) => toRecord<WalletRecord>(r));

    const assetRegistry = (
      await tx.query<Row>("select * from assets order by network asc, asset_id asc")
    ).rows.map((r) => toRecord<AssetRegistryRow>(r));

    const snapshotRows = (
      await tx.query<Row>(
        `select * from asset_snapshots
         where workspace_id = $1
         order by observed_at desc, created_at desc, id desc`,
        [cleanWorkspaceId]
      )
    ).rows.map((r) => toRecord<AssetSnapshotRow>(r));

    const allocations = (
      await tx.query<Row>(
        `select * from capital_allocations
         where workspace_id = $1 and state in ('reserved', 'committed', 'in_flight', 'finalized')
         order by created_at asc, id asc`,
        [cleanWorkspaceId]
      )
    ).rows.map((r) => toRecord<CapitalAllocationRecord>(r));

    const obligations = (
      await tx.query<Row>(
        `select * from obligations
         where workspace_id = $1 and status = 'active'
         order by deadline asc, created_at desc, id asc`,
        [cleanWorkspaceId]
      )
    ).rows.map((r) => toRecord<ObligationRecord>(r));

    const objectives = (
      await tx.query<Row>(
        `select * from objectives
         where workspace_id = $1
         order by deadline asc, created_at desc, id asc`,
        [cleanWorkspaceId]
      )
    ).rows.map((r) => toRecord<ObjectiveRecord>(r));

    if (cleanObjectiveId && !objectives.some((o) => o.id === cleanObjectiveId)) {
      throw new StoreError("not_found", "Objective not found in this workspace.");
    }

    const pendingOperations = (
      await tx.query<Row>(
        `select * from execution_operations
         where workspace_id = $1 and status in ('pending', 'submitted')
         order by created_at asc, id asc`,
        [cleanWorkspaceId]
      )
    ).rows.map((r) => toRecord<ExecutionOperationRecord>(r));

    const pendingCrossChain = (
      await tx.query<Row>(
        `select * from cross_chain_transfers
         where workspace_id = $1
           and status in ('queued', 'source_submitted', 'source_confirmed', 'in_flight', 'destination_confirmed', 'reconciliation_required')
         order by created_at asc, id asc`,
        [cleanWorkspaceId]
      )
    ).rows.map((r) => toRecord<CrossChainTransferRecord>(r));

    const activeAuthorizations = (
      await tx.query<Row>(
        `select * from authorizations
         where workspace_id = $1 and revoked_at is null and expires_at > $2::timestamptz
         order by created_at asc, id asc`,
        [cleanWorkspaceId, capturedAt]
      )
    ).rows.map((r) => toRecord<AuthorizationRecord>(r));

    const openConditions = (
      await tx.query<Row>(
        `select * from monitoring_conditions
         where workspace_id = $1 and resolved_at is null
         order by first_detected_at desc, id asc`,
        [cleanWorkspaceId]
      )
    ).rows.map((r) => toRecord<MonitoringConditionRecord>(r));

    const evidenceProviderRevisions = (
      await tx.query<Row>(
        `select id, authorization_status, ens_status, revoked_at, verified_at,
                max_price_usdc, endpoint, resolved_address, payment_destination, updated_at
         from evidence_providers
         where workspace_id = $1
         order by id asc`,
        [cleanWorkspaceId]
      )
    ).rows.map((r) => toRecord<Record<string, unknown>>(r));

    const evidenceRecordRevisions = (
      await tx.query<Row>(
        `select id, provider_id, objective_id, verification_status, invalidated_at, invalidation_reason, expires_at
         from evidence_records
         where workspace_id = $1
         order by id asc`,
        [cleanWorkspaceId]
      )
    ).rows.map((r) => toRecord<Record<string, unknown>>(r));

    const assetMetaByKey = new Map<string, AssetRegistryRow>();
    const assetsByNetwork = new Map<NetworkId, AssetRegistryRow[]>();
    for (const row of assetRegistry) {
      const normId = normalizeAssetId(row.assetId);
      const key = `${row.network}::${normId}`;
      assetMetaByKey.set(key, { ...row, assetId: normId });
      const list = assetsByNetwork.get(row.network) ?? [];
      list.push({ ...row, assetId: normId });
      assetsByNetwork.set(row.network, list);
    }

    const settlementAssetRawId = resolveSettlementAssetId(workspace);
    const settlementKey = `${workspace.settlementNetwork}::${normalizeAssetId(settlementAssetRawId)}`;
    const settlementAsset = resolveAssetIdentity(
      workspace.settlementNetwork,
      settlementAssetRawId,
      assetMetaByKey.get(settlementKey)
    );

    const snapshotsByWalletAsset = new Map<string, AssetSnapshotRow[]>();
    for (const snap of snapshotRows) {
      const key = `${snap.walletId}::${snap.network}::${normalizeAssetId(snap.assetId)}`;
      const group = snapshotsByWalletAsset.get(key) ?? [];
      group.push(snap);
      snapshotsByWalletAsset.set(key, group);
    }

    const allocsByWalletAsset = new Map<string, CapitalAllocationRecord[]>();
    for (const alloc of allocations) {
      const key = `${alloc.walletId}::${alloc.network}::${normalizeAssetId(alloc.assetId)}`;
      const group = allocsByWalletAsset.get(key) ?? [];
      group.push(alloc);
      allocsByWalletAsset.set(key, group);
    }

    const inconsistencies: StateInconsistency[] = [];
    const ledgers: AssetCapitalLedger[] = [];

    for (const wallet of wallets) {
      const netAssets = assetsByNetwork.get(wallet.network) ?? [];
      const seenAssetIds = new Set<string>(netAssets.map((a) => a.assetId));

      // Include any extra asset appearing in snapshots/allocations for this wallet just in case.
      for (const snap of snapshotRows) {
        if (snap.walletId === wallet.id && snap.network === wallet.network) {
          seenAssetIds.add(normalizeAssetId(snap.assetId));
        }
      }
      for (const alloc of allocations) {
        if (alloc.walletId === wallet.id && alloc.network === wallet.network) {
          seenAssetIds.add(normalizeAssetId(alloc.assetId));
        }
      }

      const sortedAssetIds = [...seenAssetIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      for (const normAssetId of sortedAssetIds) {
        const asset = resolveAssetIdentity(
          wallet.network,
          normAssetId,
          assetMetaByKey.get(`${wallet.network}::${normAssetId}`)
        );
        const waKey = `${wallet.id}::${wallet.network}::${asset.assetId}`;
        const snapGroup = snapshotsByWalletAsset.get(waKey) ?? [];
        const walletAllocs = allocsByWalletAsset.get(waKey) ?? [];

        let resAmt = ZERO;
        let commAmt = ZERO;
        let infAmt = ZERO;
        for (const alloc of walletAllocs) {
          const amt = BigInt(parseExactBaseUnits(alloc.amount, "allocation.amount", true));
          if (alloc.state === "reserved") resAmt += amt;
          else if (alloc.state === "committed") commAmt += amt;
          else if (alloc.state === "in_flight") infAmt += amt;
        }

        const isSettlementAssetOnSettlementWallet =
          wallet.role === "settlement" &&
          wallet.network === workspace.settlementNetwork &&
          asset.assetId === settlementAsset.assetId;

        if (snapGroup.length === 0) {
          if (isSettlementAssetOnSettlementWallet) {
            inconsistencies.push({
              code: "missing_wallet_observation",
              severity: "blocking",
              subject: `${wallet.id}:${asset.key}`,
              detail: `Settlement wallet ${wallet.address} lacks an observation for ${asset.key}.`,
            });
          }
          ledgers.push({
            asset,
            walletId: wallet.id,
            walletAddress: wallet.address,
            walletRole: wallet.role,
            observedTotal: null,
            availableCapital: null,
            reservedCapital: resAmt.toString(),
            committedCapital: commAmt.toString(),
            inFlightCapital: infAmt.toString(),
            finalizedCapital: "0",
            tokenAssociated: null,
            allowances: {},
            meta: {
              epistemic: "unknown",
              source: "none",
              observedAt: null,
              freshness: "missing",
              ageMs: null,
              verified: false,
              blockOrConsensusRef: null,
            },
          });
          continue;
        }

        const latest = snapGroup[0];
        const observedMs = Date.parse(latest.observedAt);
        const rawAgeMs = nowMs - observedMs;
        const ageMs = Math.max(0, rawAgeMs);
        const freshness: FreshnessStatus = rawAgeMs > maxFreshnessMs ? "stale" : "fresh";
        const details = extractSnapshotDetails(latest);

        const conflict = detectSnapshotConflict(snapGroup, maxFreshnessMs);
        if (conflict) {
          inconsistencies.push({
            code: "conflicting_observations",
            severity: "blocking",
            subject: `${wallet.id}:${asset.key}`,
            detail: `Conflicting observations on ${wallet.address} (${asset.key}): ${latest.source}=${latest.amount} at ${latest.observedAt} vs ${conflict.source}=${conflict.amount} at ${conflict.observedAt}.`,
          });

          ledgers.push({
            asset,
            walletId: wallet.id,
            walletAddress: wallet.address,
            walletRole: wallet.role,
            observedTotal: null,
            availableCapital: null,
            reservedCapital: resAmt.toString(),
            committedCapital: commAmt.toString(),
            inFlightCapital: infAmt.toString(),
            finalizedCapital: "0",
            tokenAssociated: details.tokenAssociated,
            allowances: details.allowances,
            meta: {
              epistemic: "unknown",
              source:
                latest.source === conflict.source ? latest.source : `${latest.source}|${conflict.source}`,
              observedAt: latest.observedAt,
              freshness,
              ageMs,
              verified: false,
              blockOrConsensusRef: details.blockOrConsensusRef,
            },
          });
          continue;
        }

        if (freshness === "stale" && isSettlementAssetOnSettlementWallet) {
          inconsistencies.push({
            code: "stale_settlement_observation",
            severity: "warning",
            subject: `${wallet.id}:${asset.key}`,
            detail: `Settlement observation on ${wallet.address} (${asset.key}) is stale (${ageMs}ms > ${maxFreshnessMs}ms).`,
          });
        }

        let finAfterAmt = ZERO;
        for (const alloc of walletAllocs) {
          if (alloc.state === "finalized" && Date.parse(alloc.updatedAt) > observedMs) {
            finAfterAmt += BigInt(parseExactBaseUnits(alloc.amount, "allocation.amount", true));
          }
        }

        const observedTotalBig = BigInt(parseExactBaseUnits(latest.amount, "snapshot.amount", true));
        const encumbrances = resAmt + commAmt + infAmt + finAfterAmt;
        let availableBig: bigint;
        if (encumbrances > observedTotalBig) {
          availableBig = ZERO;
          inconsistencies.push({
            code: "over_allocated_wallet",
            severity: "blocking",
            subject: `${wallet.id}:${asset.key}`,
            detail: `Active encumbrances (${encumbrances.toString()}) exceed observed balance (${observedTotalBig.toString()}) on ${wallet.address} (${asset.key}).`,
          });
        } else {
          availableBig = observedTotalBig - encumbrances;
        }

        ledgers.push({
          asset,
          walletId: wallet.id,
          walletAddress: wallet.address,
          walletRole: wallet.role,
          observedTotal: observedTotalBig.toString(),
          availableCapital: availableBig.toString(),
          reservedCapital: resAmt.toString(),
          committedCapital: commAmt.toString(),
          inFlightCapital: infAmt.toString(),
          finalizedCapital: finAfterAmt.toString(),
          tokenAssociated: details.tokenAssociated,
          allowances: details.allowances,
          meta: {
            epistemic: "observed",
            source: latest.source,
            observedAt: latest.observedAt,
            freshness,
            ageMs,
            verified: true,
            blockOrConsensusRef: details.blockOrConsensusRef,
          },
        });
      }
    }

    // Aggregate across active settlement wallets for settlementAsset.
    const settlementWallets = wallets.filter(
      (w) => w.role === "settlement" && w.network === workspace.settlementNetwork
    );
    if (settlementWallets.length === 0) {
      inconsistencies.push({
        code: "missing_wallet_observation",
        severity: "blocking",
        subject: settlementAsset.key,
        detail: `No active settlement wallet configured for ${settlementAsset.key}.`,
      });
    }

    const settlementLedgers = ledgers.filter(
      (l) =>
        l.walletRole === "settlement" &&
        l.asset.network === workspace.settlementNetwork &&
        l.asset.assetId === settlementAsset.assetId
    );

    let settlementReserved = "0";
    let settlementCommitted = "0";
    let settlementFinalized = "0";
    let settlementObserved: BaseUnits | null = settlementLedgers.length > 0 ? "0" : null;
    let settlementAvailable: BaseUnits | null = settlementLedgers.length > 0 ? "0" : null;
    let settlementEpistemic: EpistemicState = settlementLedgers.length > 0 ? "observed" : "unknown";

    for (const ledger of settlementLedgers) {
      settlementReserved = exactAdd(settlementReserved, ledger.reservedCapital);
      settlementCommitted = exactAdd(settlementCommitted, ledger.committedCapital);
      settlementFinalized = exactAdd(settlementFinalized, ledger.finalizedCapital);
      if (ledger.observedTotal === null || ledger.availableCapital === null) {
        settlementObserved = null;
        settlementAvailable = null;
        settlementEpistemic = "unknown";
      } else {
        settlementObserved =
          settlementObserved === null ? null : exactAdd(settlementObserved, ledger.observedTotal);
        settlementAvailable =
          settlementAvailable === null ? null : exactAdd(settlementAvailable, ledger.availableCapital);
      }
    }

    // CRITICAL CROSS-CHAIN INVARIANT: never add submitted/in-flight incoming transfers to destination liquidity.
    let inFlightIncomingExcluded = "0";
    for (const transfer of pendingCrossChain) {
      if (
        transfer.destinationNetwork === workspace.settlementNetwork &&
        SUBMITTED_OR_IN_FLIGHT_TRANSFER_STATUSES.has(transfer.status)
      ) {
        inFlightIncomingExcluded = exactAdd(inFlightIncomingExcluded, transfer.minAmountOut);
      }
    }

    const settlementTotals: FinancialStateSnapshot["settlementTotals"] = {
      observedBalance: settlementObserved,
      availableCapital: settlementAvailable,
      reservedCapital: settlementReserved,
      committedCapital: settlementCommitted,
      inFlightIncomingExcluded,
      finalizedCapital: settlementFinalized,
      epistemic: settlementEpistemic,
    };

    const networkAvailability = deriveNetworkAvailability(
      workspace.environment,
      ledgers,
      openConditions,
      options?.networkStatusOverrides
    );

    for (const network of ALL_NETWORKS) {
      const avail = networkAvailability[network];
      if (avail.status === "unavailable") {
        inconsistencies.push({
          code: "network_unavailable",
          severity: network === workspace.settlementNetwork ? "blocking" : "warning",
          subject: network,
          detail: avail.detail,
        });
      }
    }

    const pendingOperationsCount = pendingOperations.length;
    const pendingCrossChainCount = pendingCrossChain.length;
    const activeAuthorizationsCount = activeAuthorizations.length;

    const revisionHash = worldRevisionHash({
      workspaceId: workspace.id,
      environment: workspace.environment,
      objectiveId: cleanObjectiveId,
      settlementNetwork: workspace.settlementNetwork,
      settlementAsset,
      policy: {
        id: policy.id,
        version: policy.version,
        maxPerOperationUsdc: policy.maxPerOperationUsdc,
        maxDailySpendUsdc: policy.maxDailySpendUsdc,
        maxCapitalExpenditureUsdc: policy.maxCapitalExpenditureUsdc,
        maxExecutionCostUsdc: policy.maxExecutionCostUsdc,
        maxIntelligenceBudgetUsdc: policy.maxIntelligenceBudgetUsdc,
        minTreasuryReserveUsdc: policy.minTreasuryReserveUsdc,
        maxSlippageBps: policy.maxSlippageBps,
        requireHumanApproval: policy.requireHumanApproval,
        allowedNetworks: [...policy.allowedNetworks].sort(),
        allowedOperations: [...policy.allowedOperations].sort(),
        permissions: policy.permissions,
        boundAccountId: policy.boundAccountId,
      },
      ledgers: ledgers.map((l) => ({
        asset: l.asset,
        walletId: l.walletId,
        walletAddress: l.walletAddress,
        walletRole: l.walletRole,
        observedTotal: l.observedTotal,
        availableCapital: l.availableCapital,
        reservedCapital: l.reservedCapital,
        committedCapital: l.committedCapital,
        inFlightCapital: l.inFlightCapital,
        finalizedCapital: l.finalizedCapital,
        tokenAssociated: l.tokenAssociated,
        allowances: l.allowances,
        meta: {
          epistemic: l.meta.epistemic,
          source: l.meta.source,
          observedAt: l.meta.observedAt,
          freshness: l.meta.freshness,
          verified: l.meta.verified,
          blockOrConsensusRef: l.meta.blockOrConsensusRef,
        },
      })),
      settlementTotals,
      obligations: obligations.map((o) => ({
        id: o.id,
        network: o.network,
        assetId: normalizeAssetId(o.assetId),
        amount: o.amount,
        destinationAccountId: o.destinationAccountId,
        deadline: o.deadline,
        status: o.status,
        objectiveId: o.objectiveId ?? null,
        updatedAt: o.updatedAt,
      })),
      objectives: objectives.map((o) => ({
        id: o.id,
        network: o.network,
        assetId: normalizeAssetId(o.assetId),
        targetAmount: o.targetAmount,
        deadline: o.deadline,
        status: o.status,
        updatedAt: o.updatedAt,
      })),
      pendingOperationIds: pendingOperations.map((op) => op.id).sort(),
      pendingCrossChainTransfers: pendingCrossChain.map((t) => ({
        id: t.id,
        status: t.status,
        destinationNetwork: t.destinationNetwork,
        destinationToken: normalizeAssetId(t.destinationToken),
        minAmountOut: t.minAmountOut,
        updatedAt: t.updatedAt,
      })),
      activeAuthorizationIds: activeAuthorizations.map((a) => a.id).sort(),
      evidenceProviders: evidenceProviderRevisions.map((p) => ({
        id: p.id,
        authorizationStatus: p.authorizationStatus,
        ensStatus: p.ensStatus,
        revokedAt: p.revokedAt ?? null,
        verifiedAt: p.verifiedAt ?? null,
        maxPriceUsdc: p.maxPriceUsdc !== undefined && p.maxPriceUsdc !== null ? String(p.maxPriceUsdc) : null,
        endpoint: p.endpoint ?? null,
        resolvedAddress: p.resolvedAddress ?? null,
        paymentDestination: p.paymentDestination ?? null,
        updatedAt: p.updatedAt ?? null,
      })),
      evidenceRecords: evidenceRecordRevisions.map((e) => ({
        id: e.id,
        providerId: e.providerId,
        objectiveId: e.objectiveId ?? null,
        verificationStatus: e.verificationStatus,
        invalidatedAt: e.invalidatedAt ?? null,
        invalidationReason: e.invalidationReason ?? null,
        expiresAt: e.expiresAt ?? null,
      })),
      networkAvailability,
      inconsistencies,
    });

    let snapshotId: string;
    if (options?.persistSnapshot === true) {
      const stateSummary = {
        settlementNetwork: workspace.settlementNetwork,
        settlementAsset,
        settlementTotals,
        ledgerCount: ledgers.length,
        ledgers,
        pendingOperationsCount,
        pendingCrossChainCount,
        activeAuthorizationsCount,
        networkAvailability,
      };
      const inserted = (
        await tx.query<{ id: string }>(
          `insert into world_model_snapshots (
             workspace_id, environment, objective_id, revision_hash, policy_version,
             calibration_version_refs, state_summary, inconsistencies, captured_at
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           returning id`,
          [
            cleanWorkspaceId,
            workspace.environment,
            cleanObjectiveId,
            revisionHash,
            policy.version,
            "{}",
            JSON.stringify(stateSummary),
            JSON.stringify(inconsistencies),
            capturedAt,
          ]
        )
      ).rows[0];
      snapshotId = inserted.id;
    } else {
      snapshotId = randomUUID();
    }

    return {
      snapshotId,
      revisionHash,
      workspaceId: workspace.id,
      environment: workspace.environment,
      capturedAt,
      settlementNetwork: workspace.settlementNetwork,
      settlementAsset,
      policy,
      ledgers,
      settlementTotals,
      obligations,
      objectives,
      pendingOperationsCount,
      pendingCrossChainCount,
      activeAuthorizationsCount,
      networkAvailability,
      inconsistencies,
    };
  });
}
