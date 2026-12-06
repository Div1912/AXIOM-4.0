import { createPublicClient, http } from "viem";
import { mainnet } from "viem/chains";
import { normalize } from "viem/ens";
import {
  buildIntelligenceWorkspaceModel,
  type EvidenceReference,
} from "@/lib/intelligence-workspace";
import type { StoredFinancialObjective } from "@/lib/objectives";
import type {
  HederaEnvironment,
  OnboardingMode,
  TreasuryWorkspace,
} from "@/types/onboarding";

const TRUST_PROVIDERS_KEY = "axiom.trust.providers.v1";
const TRUST_CHANGE_EVENT = "axiom-trust-store-change";

export type TrustTabKey = "providers" | "evidence" | "spending";

export type ServiceCategory =
  | "Liquidity Probe"
  | "Bridge Relay Telemetry"
  | "Slippage Oracle"
  | "Risk & Attestation"
  | "Mirror Node Read";

export type ProviderAuthStatus =
  | "Authorized"
  | "Restricted"
  | "Revoked"
  | "Pending Authorization";

export type EnsResolutionStatus =
  | "Resolved (Standard ENS)"
  | "Pending Verification"
  | "Unresolved"
  | "Unsupported"
  | "Simulated";

export type EvidenceValidityStatus =
  | "Valid"
  | "Expired"
  | "Revoked"
  | "Unverified"
  | "Conflicting"
  | "Unknown";

export interface StoredTrustProvider {
  id: string;
  workspaceId: string;
  mode: OnboardingMode;
  environment: HederaEnvironment;
  ensName: string;
  resolvedAddress: string | null;
  serviceCategory: ServiceCategory;
  supportedEndpoint: string;
  maxPurchasePriceUsdc: number;
  authorizationScope: string;
  authorizationStatus: ProviderAuthStatus;
  ensResolutionStatus: EnsResolutionStatus;
  ensStandardNote: string;
  lastVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TrustProviderRow {
  id: string;
  ensIdentity: string;
  resolvedAddress: string | null;
  serviceCategory: ServiceCategory;
  authorizationStatus: ProviderAuthStatus;
  authorizationLayerNote: string;
  evidenceVerificationStatus: EvidenceValidityStatus;
  ensResolutionStatus: EnsResolutionStatus;
  ensStandardNote: string;
  lastVerifiedAt: string | null;
  reliabilityLabel: string | null;
  supportedEndpoint: string;
  supportedEvidenceTypes: string[];
  pricingLabel: string;
  authorizationScope: string;
  relatedObjectiveIds: string[];
  canManageAuth: boolean;
  isSimulated: boolean;
  stored?: StoredTrustProvider;
}

export interface TrustEvidenceRow {
  id: string;
  evidenceType: string;
  providerId: string;
  providerIdentity: string;
  relatedObjectiveId: string | null;
  relatedObjectiveName: string;
  acquisitionCostLabel: string;
  timestampIso: string;
  expiryIso: string | null;
  verificationStatus: EvidenceValidityStatus;
  applicabilityStatus:
    | "Applicable"
    | "Re-evaluation Required"
    | "Blocked"
    | "Historical Only";
  provenance: string;
  signatureStatus: string;
  contentHash: string | null;
  assumptions: string[];
  relatedDecisionRefs: string[];
  affectedStrategies: string[];
  isSimulated: boolean;
}

export interface AffectedDecisionImpact {
  id: string;
  evidenceId: string;
  providerIdentity: string;
  reason: string;
  objectiveId: string | null;
  objectiveName: string;
  strategyReferences: string[];
  completedTxNote: string;
}

export interface IntelligencePurchaseRow {
  id: string;
  providerIdentity: string;
  evidencePurchased: string;
  acquisitionCostUsdc: number;
  costLabel: string;
  relatedObjectiveLabel: string;
  paymentStatus:
    | "Simulated Settled"
    | "Backend Offline"
    | "Pending Authorization"
    | "Skipped";
  txReference: string | null;
  evsi: {
    informationGap: string;
    estimatedValueLabel: string;
    acquisitionCostLabel: string;
    decisionLabel: string;
    assumptions: string[];
  } | null;
}

export interface TrustCenterModel {
  isDemo: boolean;
  ensBackendAvailable: boolean;
  metrics: {
    authorizedProviderCount: number;
    totalProviderCount: number;
    validEvidenceCount: number;
    flaggedEvidenceCount: number;
  };
  providers: TrustProviderRow[];
  evidence: TrustEvidenceRow[];
  invalidatedImpacts: AffectedDecisionImpact[];
  spending: {
    authorizedBudgetUsdc: number;
    actualSpendingUsdc: number;
    remainingBudgetUsdc: number;
    verifiedPurchaseCount: number;
    rows: IntelligencePurchaseRow[];
  };
}

const EMPTY_PROVIDERS: StoredTrustProvider[] = [];
let cachedRawProviders: string | null | undefined = undefined;
let cachedParsedProviders: StoredTrustProvider[] = EMPTY_PROVIDERS;

function notifyTrustStoreChange(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(TRUST_CHANGE_EVENT));
  }
}

export function subscribeTrustStore(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === TRUST_PROVIDERS_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(TRUST_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(TRUST_CHANGE_EVENT, onChange);
  };
}

function isValidStoredProvider(item: unknown): item is StoredTrustProvider {
  if (typeof item !== "object" || item === null) return false;
  const p = item as Record<string, unknown>;
  return (
    typeof p.id === "string" &&
    typeof p.workspaceId === "string" &&
    (p.mode === "demo" || p.mode === "wallet") &&
    (p.environment === "testnet" || p.environment === "mainnet") &&
    typeof p.ensName === "string" &&
    typeof p.authorizationStatus === "string" &&
    typeof p.maxPurchasePriceUsdc === "number"
  );
}

export function getAllStoredProvidersSnapshot(): StoredTrustProvider[] {
  if (typeof window === "undefined") return EMPTY_PROVIDERS;
  try {
    const raw = window.localStorage.getItem(TRUST_PROVIDERS_KEY);
    if (raw === cachedRawProviders) return cachedParsedProviders;
    cachedRawProviders = raw;
    if (!raw) {
      cachedParsedProviders = EMPTY_PROVIDERS;
      return cachedParsedProviders;
    }
    const parsed: unknown = JSON.parse(raw);
    cachedParsedProviders = Array.isArray(parsed)
      ? parsed.filter(isValidStoredProvider)
      : EMPTY_PROVIDERS;
    return cachedParsedProviders;
  } catch {
    return EMPTY_PROVIDERS;
  }
}

export function getProvidersForWorkspace(
  workspace: TreasuryWorkspace,
  all: StoredTrustProvider[]
): StoredTrustProvider[] {
  return all.filter(
    (p) =>
      p.workspaceId === workspace.id &&
      p.mode === workspace.mode &&
      p.environment === workspace.environment
  );
}

export function saveStoredProvider(provider: StoredTrustProvider): void {
  if (typeof window === "undefined") return;
  const current = getAllStoredProvidersSnapshot();
  const next = [provider, ...current.filter((item) => item.id !== provider.id)];
  window.localStorage.setItem(TRUST_PROVIDERS_KEY, JSON.stringify(next));
  cachedRawProviders = undefined;
  notifyTrustStoreChange();
}

export function updateStoredProviderAuth(
  providerId: string,
  authorizationStatus: ProviderAuthStatus,
  authorizationScope?: string
): void {
  if (typeof window === "undefined") return;
  const current = getAllStoredProvidersSnapshot();
  const nowIso = new Date().toISOString();
  const next = current.map((item) =>
    item.id === providerId
      ? {
          ...item,
          authorizationStatus,
          authorizationScope: authorizationScope ?? item.authorizationScope,
          updatedAt: nowIso,
        }
      : item
  );
  window.localStorage.setItem(TRUST_PROVIDERS_KEY, JSON.stringify(next));
  cachedRawProviders = undefined;
  notifyTrustStoreChange();
}

export function generateTrustProviderId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `axiom_prov_${crypto.randomUUID().slice(0, 10)}`;
  }
  return `axiom_prov_${Date.now().toString(36)}`;
}

export function validateNewProviderInput(params: {
  ensName: string;
  supportedEndpoint: string;
  maxPriceRaw: string;
  policyIntelCapUsdc: number;
  authorizationScope: string;
}): { valid: boolean; errors: string[]; parsedMaxPrice: number } {
  const errors: string[] = [];
  const trimmedName = params.ensName.trim();
  if (!trimmedName || !trimmedName.includes(".")) {
    errors.push("Enter a valid ENS name (e.g. oracle.example.eth).");
  }
  const ep = params.supportedEndpoint.trim();
  if (!ep || (!ep.startsWith("https://") && !ep.startsWith("http://"))) {
    errors.push("Endpoint must be a valid HTTP/HTTPS URL.");
  }
  const price = Number.parseFloat(params.maxPriceRaw);
  if (!Number.isFinite(price) || price <= 0) {
    errors.push("Max purchase price must be greater than 0 USDC.");
  } else if (price > params.policyIntelCapUsdc) {
    errors.push(
      `Max price cannot exceed workspace intelligence cap (${params.policyIntelCapUsdc} USDC).`
    );
  }
  if (!params.authorizationScope.trim()) {
    errors.push("Specify authorization scope.");
  }
  return {
    valid: errors.length === 0,
    errors,
    parsedMaxPrice: Number.isFinite(price) ? price : 0,
  };
}

export async function resolveEnsProviderIdentity(ensName: string): Promise<{
  ensResolutionStatus: EnsResolutionStatus;
  resolvedAddress: string | null;
  verifiedEndpointText: string | null;
  note: string;
  checkedAtIso: string;
}> {
  const checkedAtIso = new Date().toISOString();
  const trimmed = ensName.trim();
  let normalized: string;
  try {
    normalized = normalize(trimmed);
  } catch {
    return {
      ensResolutionStatus: "Unsupported",
      resolvedAddress: null,
      verifiedEndpointText: null,
      note: "ENS name failed ENSIP-15 UTS-46 normalization.",
      checkedAtIso,
    };
  }

  if (!normalized.endsWith(".eth")) {
    return {
      ensResolutionStatus: "Pending Verification",
      resolvedAddress: null,
      verifiedEndpointText: null,
      note: "Non-.eth / proposed ENSv2 namespace cannot be assumed active on L1 RPC.",
      checkedAtIso,
    };
  }

  const rpcUrl =
    process.env.NEXT_PUBLIC_ETHEREUM_RPC ?? "https://ethereum-rpc.publicnode.com";

  try {
    const client = createPublicClient({
      chain: mainnet,
      transport: http(rpcUrl, { timeout: 6000 }),
    });
    const addr = await client.getEnsAddress({ name: normalized });
    if (!addr) {
      return {
        ensResolutionStatus: "Unresolved",
        resolvedAddress: null,
        verifiedEndpointText: null,
        note: "Standard L1 ENS lookup returned no bound Ethereum address.",
        checkedAtIso,
      };
    }
    let endpointText: string | null = null;
    try {
      endpointText = await client.getEnsText({
        name: normalized,
        key: "url",
      });
    } catch {
      endpointText = null;
    }

    return {
      ensResolutionStatus: "Resolved (Standard ENS)",
      resolvedAddress: addr,
      verifiedEndpointText: endpointText,
      note: "Resolved via standard L1 ENS (ENSIP-1/5). Does not verify data accuracy or authorization.",
      checkedAtIso,
    };
  } catch {
    return {
      ensResolutionStatus: "Pending Verification",
      resolvedAddress: null,
      verifiedEndpointText: null,
      note: "Ethereum L1 ENS RPC unreachable; identity remains Pending Verification.",
      checkedAtIso,
    };
  }
}

export function getRevokedProviderIdentities(
  workspace: TreasuryWorkspace,
  storedProviders: StoredTrustProvider[]
): string[] {
  return getProvidersForWorkspace(workspace, storedProviders)
    .filter((p) => p.authorizationStatus === "Revoked")
    .map((p) => p.ensName.toLowerCase());
}

export function buildTrustCenterModel(params: {
  workspace: TreasuryWorkspace;
  storedObjectives?: StoredFinancialObjective[];
  storedProviders?: StoredTrustProvider[];
  referenceNowMs?: number;
}): TrustCenterModel {
  const {
    workspace,
    storedObjectives = [],
    storedProviders = [],
    referenceNowMs = Date.now(),
  } = params;

  const isDemo = workspace.mode === "demo";
  const hederaShort =
    workspace.environment === "mainnet" ? "Hedera Mainnet" : "Hedera Testnet";

  const intel = buildIntelligenceWorkspaceModel({
    workspace,
    wallets: {
      hedera: {
        connected: false,
        status: "disconnected",
        walletId: null,
        walletName: null,
        accountId: null,
        network: null,
        sessionTopic: null,
        extensionId: null,
        verifiedOwnership: false,
        error: null,
      },
      evm: {
        connected: false,
        status: "disconnected",
        walletId: null,
        walletName: null,
        address: null,
        chainId: null,
        networkName: null,
        providerRdns: null,
        error: null,
      },
    },
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
    storedObjectives,
  });

  const userProviders = getProvidersForWorkspace(workspace, storedProviders);
  const overrideMap = new Map<string, StoredTrustProvider>();
  for (const p of userProviders) {
    overrideMap.set(p.id, p);
  }

  const providers: TrustProviderRow[] = [];

  // 1. Baseline Mirror Node system provider
  providers.push({
    id: `sys-mirror-${workspace.environment}`,
    ensIdentity: `mirror.${workspace.environment}.hedera`,
    resolvedAddress: workspace.settlementAccountId,
    serviceCategory: "Mirror Node Read",
    authorizationStatus: "Authorized",
    authorizationLayerNote: "System read-only ledger adapter (non-spending)",
    evidenceVerificationStatus: isDemo ? "Valid" : "Unknown",
    ensResolutionStatus: isDemo
      ? "Simulated"
      : "Resolved (Standard ENS)",
    ensStandardNote: "Verified Hedera Mirror Node infrastructure endpoint.",
    lastVerifiedAt: workspace.updatedAt,
    reliabilityLabel: null,
    supportedEndpoint:
      workspace.environment === "mainnet"
        ? "https://mainnet.mirrornode.hedera.com"
        : "https://testnet.mirrornode.hedera.com",
    supportedEvidenceTypes: ["Account USDC/HBAR Balance", "HTS Associations"],
    pricingLabel: "Free (Public Mirror Read)",
    authorizationScope: "Read-only balance verification",
    relatedObjectiveIds: intel.objectives.map((o) => o.id),
    canManageAuth: false,
    isSimulated: isDemo,
  });

  // 2. In Demo mode, include sample x402 provider (revocable via local override in demo)
  const demoX402Id = "demo-prov-x402";
  const demoX402Override = overrideMap.get(demoX402Id);
  if (isDemo) {
    const authStatus: ProviderAuthStatus =
      demoX402Override?.authorizationStatus ?? "Restricted";
    const evValidity: EvidenceValidityStatus =
      authStatus === "Revoked" ? "Revoked" : "Unverified";

    providers.push({
      id: demoX402Id,
      ensIdentity: "ens-unverified.example",
      resolvedAddress: null,
      serviceCategory: "Bridge Relay Telemetry",
      authorizationStatus: authStatus,
      authorizationLayerNote:
        "Local workspace demo override only (not on-chain enforceable)",
      evidenceVerificationStatus: evValidity,
      ensResolutionStatus: "Unresolved",
      ensStandardNote:
        "Sample external provider — ENSv2 verification not yet implemented.",
      lastVerifiedAt: null,
      reliabilityLabel: null,
      supportedEndpoint: "https://relay-probe.example/v1/quote (Sample)",
      supportedEvidenceTypes: ["Bridge Relay Finality", "Cross-Chain Delay p95"],
      pricingLabel: `Max ${Math.min(0.15, workspace.policy.maxIntelligenceBudgetUsdc)} USDC / probe (Sample)`,
      authorizationScope:
        demoX402Override?.authorizationScope ?? "Sample EVSI probe (read-only)",
      relatedObjectiveIds: intel.objectives.map((o) => o.id),
      canManageAuth: true,
      isSimulated: true,
      stored: demoX402Override ?? {
        id: demoX402Id,
        workspaceId: workspace.id,
        mode: "demo",
        environment: workspace.environment,
        ensName: "ens-unverified.example",
        resolvedAddress: null,
        serviceCategory: "Bridge Relay Telemetry",
        supportedEndpoint: "https://relay-probe.example/v1/quote",
        maxPurchasePriceUsdc: Math.min(0.15, workspace.policy.maxIntelligenceBudgetUsdc),
        authorizationScope: "Sample EVSI probe (read-only)",
        authorizationStatus: authStatus,
        ensResolutionStatus: "Unresolved",
        ensStandardNote: "Sample demo record",
        lastVerifiedAt: null,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
      },
    });
  }

  // 3. User-added ENS providers (excluding the demo override ID already merged)
  for (const p of userProviders) {
    if (p.id === demoX402Id) continue;
    const isRevoked = p.authorizationStatus === "Revoked";
    const evStatus: EvidenceValidityStatus = isRevoked
      ? "Revoked"
      : p.ensResolutionStatus === "Resolved (Standard ENS)"
        ? "Unverified"
        : "Unknown";

    providers.push({
      id: p.id,
      ensIdentity: p.ensName,
      resolvedAddress: p.resolvedAddress,
      serviceCategory: p.serviceCategory,
      authorizationStatus: p.authorizationStatus,
      authorizationLayerNote:
        "Local workspace permission only (not on-chain enforceable)",
      evidenceVerificationStatus: evStatus,
      ensResolutionStatus: p.ensResolutionStatus,
      ensStandardNote: p.ensStandardNote,
      lastVerifiedAt: p.lastVerifiedAt,
      reliabilityLabel: null,
      supportedEndpoint: p.supportedEndpoint,
      supportedEvidenceTypes: [p.serviceCategory],
      pricingLabel: `Cap ${p.maxPurchasePriceUsdc} USDC`,
      authorizationScope: p.authorizationScope,
      relatedObjectiveIds: intel.objectives.map((o) => o.id),
      canManageAuth: true,
      isSimulated: isDemo,
      stored: p,
    });
  }

  // Build Evidence Rows from shared Intelligence model + provider revocation checks
  const evidence: TrustEvidenceRow[] = [];
  const invalidatedImpacts: AffectedDecisionImpact[] = [];

  for (const ev of intel.evidence as EvidenceReference[]) {
    const matchedProvider = providers.find(
      (pr) =>
        pr.ensIdentity.toLowerCase() === ev.providerIdentity.toLowerCase() ||
        (ev.id === "demo-ev-x402" && pr.id === demoX402Id) ||
        (ev.id === "demo-ev-mirror" && pr.id.startsWith("sys-mirror"))
    );

    const providerRevoked =
      matchedProvider?.authorizationStatus === "Revoked";
    const expiryIso =
      ev.id === "demo-ev-x402"
        ? new Date(referenceNowMs + 3600 * 1000).toISOString()
        : null;
    const expired =
      expiryIso !== null && Date.parse(expiryIso) <= referenceNowMs;

    let validity: EvidenceValidityStatus;
    if (providerRevoked) {
      validity = "Revoked";
    } else if (expired) {
      validity = "Expired";
    } else if (ev.id === "demo-ev-mirror") {
      validity = "Valid";
    } else if (ev.verificationStatus === "verified") {
      validity = "Valid";
    } else if (ev.verificationStatus === "unverified" || ev.ensStatus === "unverified") {
      validity = "Unverified";
    } else {
      validity = "Unknown";
    }

    const requiresReeval =
      validity === "Revoked" || validity === "Expired";

    const objectiveMatch = intel.objectives[0] ?? null;

    const row: TrustEvidenceRow = {
      id: ev.id,
      evidenceType: ev.source,
      providerId: matchedProvider?.id ?? ev.id,
      providerIdentity: ev.providerIdentity,
      relatedObjectiveId: objectiveMatch?.id ?? null,
      relatedObjectiveName: objectiveMatch?.name ?? "Workspace baseline",
      acquisitionCostLabel:
        ev.id === "demo-ev-x402" ? "0.12 USDC (Simulated)" : "$0.00",
      timestampIso: ev.timestampIso,
      expiryIso,
      verificationStatus: validity,
      applicabilityStatus: requiresReeval
        ? "Re-evaluation Required"
        : validity === "Valid"
          ? "Applicable"
          : "Historical Only",
      provenance:
        ev.id === "demo-ev-mirror"
          ? `Hedera Mirror REST Snapshot (${hederaShort})`
          : "Sample x402 external evidence schema (ENSv2 unverified)",
      signatureStatus:
        ev.id === "demo-ev-x402" ? "No cryptographic attestation verified" : "TLS Mirror Read",
      contentHash: null,
      assumptions: [
        ev.applicability,
        requiresReeval
          ? "Invalidated or revoked evidence cannot justify unexecuted cross-chain execution."
          : "Valid strictly within quote TTL window.",
      ],
      relatedDecisionRefs: ev.relatedDecisionId ? [ev.relatedDecisionId] : [],
      affectedStrategies:
        ev.id === "demo-ev-x402"
          ? ["Mixed Funding (Hedera Local + Unichain Split)", "Cross-Chain Sourcing"]
          : ["Hedera-Local Settlement (SaucerSwap)"],
      isSimulated: isDemo,
    };

    evidence.push(row);

    if (requiresReeval) {
      const unexecutedObjectives = intel.objectives.filter(
        (o) => o.status !== "completed" && o.status !== "cancelled"
      );
      invalidatedImpacts.push({
        id: `impact-${ev.id}`,
        evidenceId: ev.id,
        providerIdentity: ev.providerIdentity,
        reason:
          validity === "Revoked"
            ? "Provider authorization was revoked in Trust Center."
            : "Evidence TTL expired or flagged invalid.",
        objectiveId: unexecutedObjectives[0]?.id ?? null,
        objectiveName:
          unexecutedObjectives[0]?.name ?? "Unexecuted workspace strategies",
        strategyReferences: row.affectedStrategies,
        completedTxNote:
          "Completed transactions remain immutable on-chain and are not retroactively reversed.",
      });
    }
  }

  // Also flag any user-revoked provider against active unexecuted objectives
  for (const pr of providers) {
    if (
      pr.authorizationStatus === "Revoked" &&
      pr.id !== demoX402Id &&
      intel.objectives.some((o) => o.status !== "completed")
    ) {
      const targetObj =
        intel.objectives.find((o) => o.status !== "completed") ?? null;
      invalidatedImpacts.push({
        id: `impact-${pr.id}`,
        evidenceId: pr.id,
        providerIdentity: pr.ensIdentity,
        reason: "Provider authorization revoked; dependent strategies require re-evaluation.",
        objectiveId: targetObj?.id ?? null,
        objectiveName: targetObj?.name ?? "Pending objectives",
        strategyReferences: pr.supportedEvidenceTypes,
        completedTxNote:
          "Historical settled executions remain unaffected.",
      });
    }
  }

  // Intelligence Spending & EVSI History (strictly separate from execution costs)
  const capUsdc = workspace.policy.maxIntelligenceBudgetUsdc;
  const spendingRows: IntelligencePurchaseRow[] = isDemo
    ? [
        {
          id: "demo-pur-1",
          providerIdentity: demoX402Override
            ? `ens-unverified.example (${demoX402Override.authorizationStatus})`
            : "ens-unverified.example (Simulated)",
          evidencePurchased: "Cross-Chain Relay Delay p95 Probe",
          acquisitionCostUsdc: 0.12,
          costLabel: "0.12 USDC (Simulated)",
          relatedObjectiveLabel:
            intel.objectives[0]?.name ?? "Cover 80.00 USDC Hedera Settlement Window",
          paymentStatus: "Simulated Settled",
          txReference: null,
          evsi: {
            informationGap: "Cross-chain relay tail latency distribution",
            estimatedValueLabel: "+2.40 USDC (Simulated EVSI)",
            acquisitionCostLabel: "0.12 USDC",
            decisionLabel: "Purchase (Simulated — Net +2.28 USDC EVSI)",
            assumptions: [
              "Deadline margin sensitive to relay delays >15 minutes",
              "Actual x402 receipts not issued in frontend Phase 03.10",
            ],
          },
        },
      ]
    : [];

  const actualSpend = spendingRows.reduce(
    (sum, r) =>
      r.paymentStatus === "Simulated Settled" ? sum + r.acquisitionCostUsdc : sum,
    0
  );
  const remaining = Math.max(0, Number((capUsdc - actualSpend).toFixed(4)));

  const authorizedCount = providers.filter(
    (p) => p.authorizationStatus === "Authorized"
  ).length;
  const validEvCount = evidence.filter(
    (e) => e.verificationStatus === "Valid"
  ).length;
  const flaggedEvCount = evidence.filter(
    (e) =>
      e.verificationStatus === "Revoked" ||
      e.verificationStatus === "Expired" ||
      e.verificationStatus === "Conflicting"
  ).length;

  return {
    isDemo,
    ensBackendAvailable: false,
    metrics: {
      authorizedProviderCount: authorizedCount,
      totalProviderCount: providers.length,
      validEvidenceCount: validEvCount,
      flaggedEvidenceCount: flaggedEvCount,
    },
    providers,
    evidence,
    invalidatedImpacts,
    spending: {
      authorizedBudgetUsdc: capUsdc,
      actualSpendingUsdc: actualSpend,
      remainingBudgetUsdc: remaining,
      verifiedPurchaseCount: isDemo ? spendingRows.length : 0,
      rows: spendingRows,
    },
  };
}
