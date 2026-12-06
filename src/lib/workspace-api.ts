import { HEDERA_NETWORKS } from "@/lib/networks";
import { assetDecimals, type ObjectiveConstraints, type StoredFinancialObjective } from "@/lib/objectives";
import type { PolicyChangeRecord } from "@/lib/settings-model";
import { apiRequest } from "@/lib/supabase";
import type { StoredTreasuryObligation } from "@/lib/treasury-management";
import { formatIntegerTokenUnits } from "@/lib/treasury-overview";
import type { HederaTransactionFeed } from "@/lib/wallets/hedera-mirror";
import type {
  DynamicLiquidityHorizonResult,
  FinancialDecisionRecord,
} from "@/types/intelligence";
import type {
  ExecutionLifecycleControlAction,
  ExecutionOverviewSnapshot,
  ExecutionPlanRecord,
  SettlementProof,
} from "@/types/execution";
import type {
  AdaptiveModelSnapshot,
  CalibratedEstimateRecord,
  FinancialStateSnapshot,
  UnifiedFinancialWorldSnapshot,
} from "@/types/world-model";
import type {
  AgentEventRecord,
  AgentIdentityRecord,
  AuditRecord,
  CrossChainRouteQuote,
  CrossChainTransferRecord,
  FinancialPolicyRecord,
  HcsAnchorReceipt,
  HcsTopicRecord,
  NetworkId,
  ObjectiveRecord,
  ObligationRecord,
  SignedEvidenceEnvelope,
  TreasurySummary,
  UniswapQuoteResult,
  WalletRecord,
  WorkspaceRecord,
  X402PaymentRecord,
} from "@/types/finance";
import type {
  DisplayCurrency,
  FinancialPolicy,
  HederaAccountInspection,
  SettlementAsset,
  TreasuryWorkspace,
  UnichainAccountInspection,
} from "@/types/onboarding";

export interface ServerWorkspaceEntry extends WorkspaceRecord {
  role: string;
  importRef?: string | null;
}

export interface WorkspaceActivityResponse {
  events: AgentEventRecord[];
  auditRecords: AuditRecord[];
  policyHistory: FinancialPolicyRecord[];
  transactions: HederaTransactionFeed | null;
}

const serverIdCache = new Map<string, string>();
const inflightServerIdResolution = new Map<string, Promise<string | null>>();
const inflightBalanceRefreshes = new Map<string, ReturnType<typeof executeRefreshTreasuryBalances>>();
let cacheOwnerUserId: string | null = null;

export function clearServerWorkspaceIdCache(): void {
  serverIdCache.clear();
  inflightServerIdResolution.clear();
  cacheOwnerUserId = null;
}

export function rememberServerWorkspaceId(userId: string, localOrServerId: string, serverId: string): void {
  if (cacheOwnerUserId && cacheOwnerUserId !== userId) {
    serverIdCache.clear();
    inflightServerIdResolution.clear();
  }
  cacheOwnerUserId = userId;
  serverIdCache.set(localOrServerId, serverId);
  serverIdCache.set(serverId, serverId);
}

export async function resolveServerWorkspaceId(
  workspace: TreasuryWorkspace,
  userId: string
): Promise<string | null> {
  if (workspace.mode === "demo") return null;
  if (cacheOwnerUserId !== userId) {
    serverIdCache.clear();
    inflightServerIdResolution.clear();
    cacheOwnerUserId = userId;
  }
  const cached = serverIdCache.get(workspace.id);
  if (cached) return cached;

  const inflightKey = `${userId}:${workspace.id}`;
  const existing = inflightServerIdResolution.get(inflightKey);
  if (existing) return existing;

  const promise = (async () => {
    const res = await apiRequest<ServerWorkspaceEntry[]>("/api/workspaces?view=records", undefined, "GET", 25_000);
    if (!("data" in res)) return null;
    for (const row of res.data) {
      rememberServerWorkspaceId(userId, row.id, row.id);
      if (row.importRef) rememberServerWorkspaceId(userId, row.importRef, row.id);
    }
    return serverIdCache.get(workspace.id) ?? null;
  })().finally(() => {
    inflightServerIdResolution.delete(inflightKey);
  });

  inflightServerIdResolution.set(inflightKey, promise);
  return promise;
}

export const fetchTreasurySummary = (serverId: string, refresh = false) =>
  apiRequest<TreasurySummary>(
    `/api/workspaces/${serverId}/treasury${refresh ? "?refresh=1" : ""}`,
    undefined,
    "GET",
    30_000
  );

function executeRefreshTreasuryBalances(serverId: string) {
  return apiRequest<{ summary: TreasurySummary; snapshotsRecorded: number; observationErrors: string[] }>(
    `/api/workspaces/${serverId}/treasury`,
    {},
    "POST",
    30_000
  );
}

export const refreshTreasuryBalances = (serverId: string) => {
  const existing = inflightBalanceRefreshes.get(serverId);
  if (existing) return existing;
  const promise = executeRefreshTreasuryBalances(serverId).finally(() => {
    inflightBalanceRefreshes.delete(serverId);
  });
  inflightBalanceRefreshes.set(serverId, promise);
  return promise;
};

export const fetchWorkspaceWallets = (serverId: string) =>
  apiRequest<WalletRecord[]>(`/api/workspaces/${serverId}/wallets`);

export const addWorkspaceWallet = (
  serverId: string,
  body: { network: NetworkId; address: string; role: WalletRecord["role"]; label?: string }
) => apiRequest<WalletRecord>(`/api/workspaces/${serverId}/wallets`, body, "POST");

export const updateWorkspaceWallet = (
  serverId: string,
  body: { walletId: string; role?: WalletRecord["role"]; label?: string | null; disabled?: boolean }
) => apiRequest<WalletRecord>(`/api/workspaces/${serverId}/wallets`, body, "PATCH");

export const createWorkspaceObligation = (
  serverId: string,
  body: { name: string; asset: SettlementAsset; amount: string; destinationAccountId: string; deadline: string; objectiveId?: string | null }
) => apiRequest<ObligationRecord>(`/api/workspaces/${serverId}/obligations`, body, "POST");

export const updateWorkspaceObligation = (
  serverId: string,
  obligationId: string,
  body: {
    name?: string;
    asset?: SettlementAsset;
    amount?: string;
    destinationAccountId?: string;
    deadline?: string;
    objectiveId?: string | null;
    status?: "active" | "settled" | "cancelled";
  }
) => apiRequest<ObligationRecord>(`/api/workspaces/${serverId}/obligations/${obligationId}`, body, "PATCH");

export const createWorkspaceObjective = (
  serverId: string,
  body: {
    prompt?: string;
    name?: string;
    description?: string;
    destinationAccountId: string;
    asset: SettlementAsset;
    targetAmount: string;
    amountInterpretation?: "target_total_balance" | "additional_amount";
    associatedObligationIds?: string[];
    deadlinePreset?: string;
    deadline: string;
    constraints: ObjectiveConstraints;
    status?: "draft" | "created";
  }
) => apiRequest<ObjectiveRecord>(`/api/workspaces/${serverId}/objectives`, body, "POST");

export const updateWorkspaceObjective = (
  serverId: string,
  objectiveId: string,
  body: Record<string, unknown>
) => apiRequest<ObjectiveRecord>(`/api/workspaces/${serverId}/objectives/${objectiveId}`, body, "PATCH");

export const createWorkspacePolicy = (serverId: string, policy: FinancialPolicy) =>
  apiRequest<FinancialPolicyRecord>(`/api/workspaces/${serverId}/policies`, { policy }, "POST");

export const updateWorkspaceMetadata = (
  serverId: string,
  patch: { name?: string; settlementAsset?: SettlementAsset; displayCurrency?: DisplayCurrency }
) => apiRequest<WorkspaceRecord>(`/api/workspaces/${serverId}`, patch, "PATCH");

export const fetchWorkspaceActivity = (serverId: string) =>
  apiRequest<WorkspaceActivityResponse>(`/api/workspaces/${serverId}/activity`, undefined, "GET", 25_000);

// Adapters converting authoritative Postgres records into existing frontend view-model inputs ----------

export function toStoredObjective(workspace: TreasuryWorkspace, rec: ObjectiveRecord): StoredFinancialObjective {
  const asset: SettlementAsset = rec.assetId === "HBAR" ? "HBAR" : "USDC";
  const dec = assetDecimals(asset);
  const c = (rec.constraints ?? {}) as Record<string, unknown>;
  const policyMicro = (v: string | null) => (v ? Number(BigInt(v)) / 1e6 : 0);
  return {
    id: rec.id,
    workspaceId: workspace.id,
    name: rec.name,
    description: rec.description,
    objectiveType: "target_settlement_balance",
    settlementNetwork: workspace.environment,
    settlementAccountId: rec.destinationAccountId,
    asset,
    targetAmountBaseUnits: rec.targetAmount,
    targetAmountFormatted: formatIntegerTokenUnits(BigInt(rec.targetAmount), dec, dec).replace(/,/g, ""),
    deadlinePreset: (c.deadlinePreset as StoredFinancialObjective["deadlinePreset"]) ?? "custom",
    deadlineIso: rec.deadline,
    constraints: {
      maxExecutionCostUsdc: policyMicro(rec.maxExecutionCostUsdc),
      maxIntelligenceBudgetUsdc: policyMicro(rec.maxIntelligenceBudgetUsdc),
      maxCapitalExpenditureUsdc: policyMicro(rec.maxCapitalExpenditureUsdc),
      maxSlippageBps: rec.maxSlippageBps,
      minTreasuryReserveUsdc: policyMicro(rec.minTreasuryReserveUsdc),
      allowCrossChainFunding: Boolean(c.allowCrossChainFunding),
      requireHumanApproval: Boolean(c.requireHumanApproval ?? true),
      allowedFundingSources: (c.allowedFundingSources as ObjectiveConstraints["allowedFundingSources"]) ?? ["hedera_local"],
      allowedFundingNetworks: (c.allowedFundingNetworks as ObjectiveConstraints["allowedFundingNetworks"]) ?? ["hedera"],
      allowedFundingAssets: (c.allowedFundingAssets as ObjectiveConstraints["allowedFundingAssets"]) ?? ["USDC"],
      executionRestrictions: String(c.executionRestrictions ?? ""),
    },
    status: rec.status,
    mode: "wallet",
    environment: workspace.environment,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

export function toStoredObligation(workspace: TreasuryWorkspace, rec: ObligationRecord): StoredTreasuryObligation {
  const asset: SettlementAsset = rec.assetId === "HBAR" ? "HBAR" : "USDC";
  const dec = assetDecimals(asset);
  return {
    id: rec.id,
    workspaceId: workspace.id,
    mode: "wallet",
    environment: workspace.environment,
    name: rec.name,
    asset,
    amountBaseUnits: rec.amount,
    amountFormatted: formatIntegerTokenUnits(BigInt(rec.amount), dec, 2).replace(/,/g, ""),
    settlementNetwork: "hedera",
    destinationAccountId: rec.destinationAccountId,
    deadlineIso: rec.deadline,
    status: rec.status === "cancelled" ? "cancelled" : "active",
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

export function policyRecordToPolicy(p: FinancialPolicyRecord): FinancialPolicy {
  const usdcVal = (v: string | null) => (v === null || v === undefined ? undefined : Number(BigInt(v)) / 1e6);
  const perms = (p.permissions ?? {}) as Record<string, unknown>;
  return {
    maxPerOperationUsdc: Number(BigInt(p.maxPerOperationUsdc)) / 1e6,
    maxDailySpendUsdc: Number(BigInt(p.maxDailySpendUsdc)) / 1e6,
    maxCapitalExpenditureUsdc: usdcVal(p.maxCapitalExpenditureUsdc),
    maxExecutionCostUsdc: usdcVal(p.maxExecutionCostUsdc),
    maxIntelligenceBudgetUsdc: Number(BigInt(p.maxIntelligenceBudgetUsdc)) / 1e6,
    minTreasuryReserveUsdc: usdcVal(p.minTreasuryReserveUsdc),
    maxSlippageBps: p.maxSlippageBps ?? undefined,
    requireHumanApproval: p.requireHumanApproval,
    allowedExecutionNetworks: p.allowedNetworks,
    allowedOperations: p.allowedOperations,
    allowCrossChainFunding: Boolean(perms.allowCrossChainFunding),
    allowMixedFunding: Boolean(perms.allowMixedFunding),
    allowUniswapSourcing: Boolean(perms.allowUniswapSourcing),
    allowX402Evidence: Boolean(perms.allowX402Evidence),
    delegatedExecutionRequested: Boolean(perms.delegatedExecutionRequested),
    executionPaused: Boolean(perms.executionPaused),
    paidEvidencePaused: Boolean(perms.paidEvidencePaused),
    boundAccountId: p.boundAccountId,
  };
}

export function toWorkspaceFromSummary(prev: TreasuryWorkspace, summary: TreasurySummary): TreasuryWorkspace {
  const unichainWallet = summary.wallets.find(
    (w) => !w.disabledAt && w.network.startsWith("unichain-")
  );
  return {
    ...prev,
    name: summary.workspace.name,
    environment: summary.workspace.environment === "mainnet" ? "mainnet" : "testnet",
    settlementAccountId: summary.workspace.settlementAccountId ?? prev.settlementAccountId,
    defaultSettlementAsset: summary.workspace.settlementAsset,
    displayCurrency: summary.workspace.displayCurrency,
    policy: policyRecordToPolicy(summary.policy),
    externalFundingNetwork: unichainWallet ? "unichain" : prev.externalFundingNetwork,
    externalFundingEnvironment: unichainWallet
      ? (unichainWallet.network === "unichain-mainnet" ? "unichain-mainnet" : "unichain-sepolia")
      : prev.externalFundingEnvironment,
    externalFundingAccountAddress: unichainWallet?.address ?? prev.externalFundingAccountAddress,
    updatedAt: summary.workspace.updatedAt,
  };
}

export function toHederaInspectionFromSummary(summary: TreasurySummary): HederaAccountInspection | null {
  const ws = summary.workspace;
  if (!ws.settlementAccountId) return null;
  const hEnv = ws.environment === "mainnet" ? "mainnet" : "testnet";
  const net = HEDERA_NETWORKS[hEnv];
  const hbarObs = summary.assets.find(
    (a) => a.network === net.id && a.assetId === "HBAR" && a.walletAddress === ws.settlementAccountId
  );
  const usdcObs = summary.assets.find(
    (a) => a.network === net.id && a.assetId === net.usdcAsset.identifier && a.walletAddress === ws.settlementAccountId
  );
  const hasHbar = hbarObs?.amount !== null && hbarObs?.amount !== undefined;
  const hasUsdc = usdcObs?.amount !== null && usdcObs?.amount !== undefined;
  const ready = hasHbar || hasUsdc;
  const usdcAssociated =
    typeof usdcObs?.tokenAssociated === "boolean"
      ? usdcObs.tokenAssociated
      : hasUsdc
        ? true
        : null;
  return {
    accountId: ws.settlementAccountId,
    network: hEnv,
    status: ready ? "ready" : (summary.calculationInputs.observationErrors.length > 0 ? "error" : "unavailable"),
    existsOnNetwork: ready ? true : null,
    evmAddress: null,
    hbarBalance: hasHbar && hbarObs?.amount ? formatIntegerTokenUnits(BigInt(hbarObs.amount), 8, 4) : null,
    usdcBalance:
      usdcAssociated === false
        ? null
        : hasUsdc && usdcObs?.amount
          ? formatIntegerTokenUnits(BigInt(usdcObs.amount), 6, 2)
          : null,
    hbarTinybars: hbarObs?.amount ?? null,
    usdcBaseUnits: usdcObs?.amount ?? null,
    usdcAssociated,
    associatedTokenCount: null,
    otherTokens: [],
    fetchedAt: usdcObs?.observedAt ?? hbarObs?.observedAt ?? null,
    error: !ready && summary.calculationInputs.observationErrors.length > 0
      ? summary.calculationInputs.observationErrors.join(" · ")
      : null,
  };
}

export function toUnichainInspectionFromSummary(summary: TreasurySummary): UnichainAccountInspection | null {
  const uniEth = summary.assets.find((a) => a.network.startsWith("unichain-") && a.assetId === "ETH");
  const uniUsdc = summary.assets.find((a) => a.network.startsWith("unichain-") && a.symbol === "USDC");
  const ref = uniUsdc ?? uniEth;
  if (!ref) return null;
  const ready = ref.amount !== null;
  return {
    address: ref.walletAddress,
    network: ref.network === "unichain-mainnet" ? "unichain-mainnet" : "unichain-sepolia",
    status: ready ? "ready" : (summary.calculationInputs.observationErrors.length > 0 ? "error" : "unavailable"),
    nativeEthBalance: uniEth?.amount ? formatIntegerTokenUnits(BigInt(uniEth.amount), 18, 4) : null,
    usdcBalance: uniUsdc?.amount ? formatIntegerTokenUnits(BigInt(uniUsdc.amount), 6, 2) : null,
    nativeWei: uniEth?.amount ?? undefined,
    usdcBaseUnits: uniUsdc?.amount ?? undefined,
    fetchedAt: ref.observedAt,
    error: !ready && summary.calculationInputs.observationErrors.length > 0
      ? summary.calculationInputs.observationErrors.join(" · ")
      : null,
  };
}

export function toPolicyHistoryFromVersions(
  workspace: TreasuryWorkspace,
  versions: FinancialPolicyRecord[]
): PolicyChangeRecord[] {
  const sorted = [...versions].sort((a, b) => b.version - a.version);
  const out: PolicyChangeRecord[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const curr = sorted[i];
    const prev = sorted[i + 1];
    if (!prev) {
      out.push({
        id: curr.id,
        workspaceId: workspace.id,
        mode: "wallet",
        environment: workspace.environment,
        fieldLabel: `Policy v${curr.version} initialized`,
        previousValue: "None",
        updatedValue: `Max Op ${formatIntegerTokenUnits(BigInt(curr.maxPerOperationUsdc), 6, 2)} USDC`,
        timestampIso: curr.createdAt,
        authorizationRef: null,
      });
      continue;
    }
    const pushIf = (label: string, oldV: string, newV: string) => {
      if (oldV !== newV) {
        out.push({
          id: `${curr.id}:${label}`,
          workspaceId: workspace.id,
          mode: "wallet",
          environment: workspace.environment,
          fieldLabel: `${label} (v${curr.version})`,
          previousValue: oldV,
          updatedValue: newV,
          timestampIso: curr.createdAt,
          authorizationRef: null,
        });
      }
    };
    pushIf("Max Spend / Op", `${formatIntegerTokenUnits(BigInt(prev.maxPerOperationUsdc), 6, 2)} USDC`, `${formatIntegerTokenUnits(BigInt(curr.maxPerOperationUsdc), 6, 2)} USDC`);
    pushIf("Max Daily Spend", `${formatIntegerTokenUnits(BigInt(prev.maxDailySpendUsdc), 6, 2)} USDC`, `${formatIntegerTokenUnits(BigInt(curr.maxDailySpendUsdc), 6, 2)} USDC`);
    pushIf("Human Approval", String(prev.requireHumanApproval), String(curr.requireHumanApproval));
    pushIf("Execution Paused", String(Boolean(prev.permissions.executionPaused)), String(Boolean(curr.permissions.executionPaused)));
    pushIf("Cross-Chain Funding", String(Boolean(prev.permissions.allowCrossChainFunding)), String(Boolean(curr.permissions.allowCrossChainFunding)));
  }
  return out;
}

// Phase 05.03-05.08 Web3 Infrastructure client helpers

export const fetchWorkspaceUniswap = (serverId: string, owner?: string) =>
  apiRequest<{ environment: string; capabilities: Array<{ id: string; status: string; detail: string }>; tokenAccess: unknown }>(
    `/api/workspaces/${serverId}/uniswap${owner ? `?owner=${encodeURIComponent(owner)}` : ""}`,
    undefined,
    "GET",
    25_000
  );

export const quoteWorkspaceUniswap = (
  serverId: string,
  body: { tokenIn: string; tokenOut: string; amountIn?: string; amountOut?: string; slippageBps: number; sender: string; recipient?: string }
) => apiRequest<UniswapQuoteResult>(`/api/workspaces/${serverId}/uniswap`, body, "POST", 25_000);

export const prepareWorkspaceUniswapSwap = (serverId: string, body: Record<string, unknown>) =>
  apiRequest<Record<string, unknown>>(`/api/workspaces/${serverId}/uniswap/prepare`, body, "POST", 25_000);

export const fetchWorkspaceCrossChain = (serverId: string, objectiveId?: string) =>
  apiRequest<{
    environment: string;
    capabilities: Array<{ id: string; status: string; detail: string }>;
    transfers: CrossChainTransferRecord[];
  }>(`/api/workspaces/${serverId}/cross-chain${objectiveId ? `?objectiveId=${encodeURIComponent(objectiveId)}` : ""}`, undefined, "GET", 25_000);

export const quoteWorkspaceCrossChain = (
  serverId: string,
  body: { objectiveId: string; amountUsdt0?: string; slippageBps?: number; recipientHederaAccount?: string; sourceWalletId?: string }
) => apiRequest<CrossChainRouteQuote>(`/api/workspaces/${serverId}/cross-chain`, { action: "quote", ...body }, "POST", 25_000);

export const createWorkspaceCrossChainTransfer = (serverId: string, body: Record<string, unknown>) =>
  apiRequest<CrossChainTransferRecord>(`/api/workspaces/${serverId}/cross-chain`, { action: "create", ...body }, "POST");

export const updateWorkspaceCrossChainTransfer = (serverId: string, transferId: string, body: Record<string, unknown>) =>
  apiRequest<CrossChainTransferRecord>(`/api/workspaces/${serverId}/cross-chain/${transferId}`, body, "PATCH");

export const fetchWorkspaceProviders = (serverId: string) =>
  apiRequest<{ providers: Array<Record<string, unknown>>; standardsNote?: string }>(`/api/workspaces/${serverId}/providers`);

export const previewWorkspaceProviderEns = (serverId: string, ensName: string) =>
  apiRequest<{ preview: true; resolution: Record<string, unknown> }>(
    `/api/workspaces/${serverId}/providers`,
    { ensName, previewOnly: true },
    "POST"
  );

export const registerWorkspaceProvider = (
  serverId: string,
  body: {
    ensName: string;
    serviceCategory?: string;
    endpoint?: string;
    authorizationScope?: string;
    maxPriceUsdc?: string;
    paymentNetwork?: string | null;
    refresh?: boolean;
    probeLive?: boolean;
  }
) => apiRequest<Record<string, unknown>>(`/api/workspaces/${serverId}/providers`, body, "POST");

export const updateWorkspaceProvider = (serverId: string, providerId: string, body: Record<string, unknown>) =>
  apiRequest<Record<string, unknown>>(`/api/workspaces/${serverId}/providers/${providerId}`, body, "PATCH");

export const verifyWorkspaceProviderEvidence = (
  serverId: string,
  providerId: string,
  body: { envelope: SignedEvidenceEnvelope; objectiveId?: string; persist?: boolean }
) => apiRequest<Record<string, unknown>>(`/api/workspaces/${serverId}/providers/${providerId}`, body, "POST");

export const fetchWorkspaceX402 = (serverId: string) =>
  apiRequest<{
    payments: X402PaymentRecord[];
    budget: { totalBudgetUsdc: string; committedSpendUsdc: string; remainingBudgetUsdc: string };
    facilitator: { status: string; facilitatorUrl: string; schemes?: string[]; networks?: string[]; error?: string };
  }>(`/api/workspaces/${serverId}/x402`, undefined, "GET", 25_000);

export const probeWorkspaceX402 = (
  serverId: string,
  body: { providerId: string; objectiveId?: string; resourcePath?: string; evsiExpectedValueUsdc?: string }
) => apiRequest<Record<string, unknown>>(`/api/workspaces/${serverId}/x402`, body, "POST", 25_000);

export const updateWorkspaceX402Payment = (
  serverId: string,
  paymentId: string,
  body: { action: "approve_and_settle" | "reject" | "reconcile"; signedPaymentHeader?: string }
) => apiRequest<Record<string, unknown>>(`/api/workspaces/${serverId}/x402/${paymentId}`, body, "PATCH", 30_000);

export const fetchWorkspaceHcsTopics = (serverId: string) =>
  apiRequest<{ topics: HcsTopicRecord[]; capabilities: Array<{ id: string; status: string; detail: string }> }>(
    `/api/workspaces/${serverId}/audit/topics`,
    undefined,
    "GET",
    25_000
  );

export const createWorkspaceHcsTopic = (serverId: string, memo?: string) =>
  apiRequest<HcsTopicRecord>(`/api/workspaces/${serverId}/audit/topics`, { memo }, "POST", 30_000);

export const anchorWorkspaceAuditRecord = (serverId: string, auditRecordId: string) =>
  apiRequest<HcsAnchorReceipt>(`/api/workspaces/${serverId}/audit/anchor`, { auditRecordId }, "POST", 30_000);

export const verifyWorkspaceAuditAnchor = (serverId: string, auditRecordId: string) =>
  apiRequest<Record<string, unknown>>(`/api/workspaces/${serverId}/audit/anchor?auditRecordId=${encodeURIComponent(auditRecordId)}`, undefined, "GET", 25_000);

export const fetchWorkspaceAgentIdentity = (serverId: string, network?: "mainnet" | "sepolia", tokenId?: string) => {
  const qs = new URLSearchParams();
  if (network) qs.set("network", network);
  if (tokenId) qs.set("tokenId", tokenId);
  const s = qs.toString();
  return apiRequest<{
    identities: AgentIdentityRecord[];
    erc8004: Record<string, unknown>;
    authorityBoundary: Record<string, unknown>;
  }>(`/api/workspaces/${serverId}/agent-identity${s ? `?${s}` : ""}`, undefined, "GET", 25_000);
};

export const registerWorkspaceAgentIdentity = (
  serverId: string,
  body: { publicKeyCommitment: string; profileLabel?: string; erc8004TokenId?: string | number; erc8004Network?: "mainnet" | "sepolia"; hcsTopicId?: string }
) => apiRequest<AgentIdentityRecord>(`/api/workspaces/${serverId}/agent-identity`, body, "POST");

export const updateWorkspaceAgentIdentity = (
  serverId: string,
  body: { identityId: string; action: "rotate" | "revoke"; newPublicKeyCommitment?: string; reason?: string }
) => apiRequest<AgentIdentityRecord>(`/api/workspaces/${serverId}/agent-identity`, body, "PATCH");

// Phase 06 Financial World Model client helpers

export const fetchWorkspaceWorldModel = (
  serverId: string,
  opts?: { objectiveId?: string; includeLiquidity?: boolean; cache?: boolean }
) => {
  const qs = new URLSearchParams();
  if (opts?.objectiveId) qs.set("objectiveId", opts.objectiveId);
  if (opts?.includeLiquidity === false) qs.set("liquidity", "0");
  if (opts?.cache) qs.set("cache", "1");
  const s = qs.toString();
  return apiRequest<UnifiedFinancialWorldSnapshot>(
    `/api/workspaces/${serverId}/world-model${s ? `?${s}` : ""}`,
    undefined,
    "GET",
    35_000
  );
};

export const triggerWorkspaceWorldAction = (
  serverId: string,
  body: {
    action: "snapshot" | "state_only" | "calibrate" | "adaptive_status" | "demonstrate";
    objectiveId?: string;
    liveNetworkProbes?: boolean;
  }
) => apiRequest<UnifiedFinancialWorldSnapshot | FinancialStateSnapshot | AdaptiveModelSnapshot | Record<string, unknown>>(
  `/api/workspaces/${serverId}/world-model`,
  body,
  "POST",
  35_000
);

export const fetchWorkspaceSnapshotLineage = (serverId: string, snapshotId: string) =>
  apiRequest<{ snapshotId: string; capturedAt: string; policyVersion: number; calibrations: CalibratedEstimateRecord[] }>(
    `/api/workspaces/${serverId}/world-model?snapshotId=${encodeURIComponent(snapshotId)}`
  );

// Phase 07 Core Intelligence Engine client helpers

export const fetchWorkspaceDecisions = (
  serverId: string,
  opts?: { objectiveId?: string; limit?: number }
) => {
  const qs = new URLSearchParams();
  if (opts?.objectiveId) qs.set("objectiveId", opts.objectiveId);
  if (opts?.limit) qs.set("limit", String(opts.limit));
  const s = qs.toString();
  return apiRequest<{ decisions: FinancialDecisionRecord[]; count: number }>(
    `/api/workspaces/${serverId}/intelligence${s ? `?${s}` : ""}`
  );
};

export const fetchWorkspaceDecision = (serverId: string, decisionId: string) =>
  apiRequest<FinancialDecisionRecord>(
    `/api/workspaces/${serverId}/intelligence?decisionId=${encodeURIComponent(decisionId)}`
  );

export const evaluateWorkspaceObjectiveIntelligence = (
  serverId: string,
  body: {
    action?: "evaluate" | "recover";
    objectiveId: string;
    persist?: boolean;
    useLlm?: boolean;
    acquireEvidence?: boolean;
    includeRecovery?: boolean;
    recoveryTriggers?: string[];
  }
) =>
  apiRequest<{
    decision: FinancialDecisionRecord;
    horizon: DynamicLiquidityHorizonResult;
    persistedStrategyIds: Record<string, string>;
    executionPlan?: ExecutionPlanRecord | null;
  }>(`/api/workspaces/${serverId}/intelligence`, body, "POST", 45_000);

export const fetchWorkspaceDemonstrations = (serverId: string) =>
  apiRequest<Record<string, unknown>>(
    `/api/workspaces/${serverId}/intelligence?mode=demonstrations`,
    undefined,
    "GET",
    45_000
  );

export const fetchWorkspaceBenchmarkSuite = (serverId: string) =>
  apiRequest<Record<string, unknown>>(
    `/api/workspaces/${serverId}/intelligence?mode=benchmark`,
    undefined,
    "GET",
    30_000
  );

// Phase 08 Execution & Recovery client helpers

export interface WorkspaceExecutionSummaryResponse {
  plans: ExecutionPlanRecord[];
  selectedOverview: ExecutionOverviewSnapshot | null;
  objectiveSettlement: {
    targetAmount: string;
    objectiveType: "target_settlement_balance";
    currentConfirmedBalance: string | null;
    confirmedAcquiredByExecutions: string;
    remainingShortfall: string | null;
    completed: boolean;
    detail: string;
  } | null;
  historicalHederaSwap: SettlementProof | null;
  signerConfigured: boolean;
  signerAccountId?: string | null;
}

export const fetchWorkspaceExecutionPlans = (
  serverId: string,
  opts?: { planId?: string; objectiveId?: string; includeHistorical?: boolean }
) => {
  const qs = new URLSearchParams();
  if (opts?.planId) qs.set("planId", opts.planId);
  if (opts?.objectiveId) qs.set("objectiveId", opts.objectiveId);
  if (opts?.includeHistorical) qs.set("historical", "1");
  const s = qs.toString();
  return apiRequest<WorkspaceExecutionSummaryResponse>(
    `/api/workspaces/${serverId}/execution-plans${s ? `?${s}` : ""}`,
    undefined,
    "GET",
    25_000
  );
};

export const triggerWorkspaceExecutionAction = (
  serverId: string,
  body:
    | { action: "compile"; decisionId: string; expirySeconds?: number; recoveryBudgetUsdc?: string }
    | { action: "authorize"; planId: string; mode: "agent" | "wallet"; signerAccount?: string; walletId?: string; expirySeconds?: number }
    | { action: ExecutionLifecycleControlAction; planId: string; reason?: string }
    | { action: "step"; planId: string; maxSteps?: number }
    | { action: "reconcile"; operationId: string; txReference?: string }
    | { action: "recover"; planId: string; trigger: string; reason?: string; observedPartialSettled?: string }
    | { action: "demonstrations" }
) => apiRequest<Record<string, unknown>>(`/api/workspaces/${serverId}/execution-plans`, body, "POST", 35_000);

export const fetchPhase08Demonstrations = (serverId: string) =>
  apiRequest<Record<string, unknown>>(
    `/api/workspaces/${serverId}/execution-plans?mode=demonstrations`,
    undefined,
    "GET",
    35_000
  );
