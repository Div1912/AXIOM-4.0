import { buildIntelligenceWorkspaceModel } from "@/lib/intelligence-workspace";
import { HEDERA_NETWORKS, UNICHAIN_NETWORKS } from "@/lib/networks";
import { getObjectivesForWorkspace, type StoredFinancialObjective } from "@/lib/objectives";
import { buildStrategyLabModel } from "@/lib/strategy-lab";
import type { PolicyChangeRecord } from "@/lib/settings-model";
import type { StoredTreasuryObligation } from "@/lib/treasury-management";
import {
  formatObjectiveAmount,
  toFinancialObjective,
} from "@/lib/treasury-overview";
import type { StoredTrustProvider } from "@/lib/trust-center";
import type { HederaTransactionFeed } from "@/lib/wallets/hedera-mirror";
import type {
  ConnectedWallet,
  HederaAccountInspection,
  TreasuryWorkspace,
  UnichainAccountInspection,
} from "@/types/onboarding";

export type ActivityTabKey = "all" | "transactions" | "audit";

export type ActivityEventType =
  | "Financial objective created"
  | "Agent investigation completed"
  | "Strategy selected"
  | "Financial evidence acquired"
  | "Provider authorization changed"
  | "Financial authorization requested"
  | "Transaction submitted"
  | "Settlement verified"
  | "Recovery initiated"
  | "Financial objective completed"
  | "HCS decision record published";

export type ActivityStatusLabel =
  | "Verified"
  | "Recorded"
  | "Pending"
  | "Awaiting Auth"
  | "Failed"
  | "Simulated"
  | "Unverified";

export interface ActivityEventRow {
  id: string;
  eventType: ActivityEventType;
  description: string;
  objectiveId: string | null;
  objectiveName: string;
  networkName: string;
  timestampIso: string;
  status: ActivityStatusLabel;
  isSimulated: boolean;
  details: {
    sourceModule: string;
    policyContext: string;
    evidenceRef: string | null;
    txIdentifier: string | null;
    explorerUrl: string | null;
  };
}

export type TransactionCategory =
  | "Hedera ledger transfer"
  | "Local DeFi operation"
  | "Uniswap swap"
  | "Cross-chain transfer"
  | "Destination conversion"
  | "Authorized evidence payment";

export interface TransactionRecordRow {
  id: string;
  txType: TransactionCategory | string;
  assetAndAmount: string;
  networkName: string;
  transactionId: string | null;
  executionCostLabel: string;
  timestampIso: string;
  status: "Confirmed" | "Failed" | "Unsubmitted" | "Simulated Schema";
  explorerUrl: string | null;
  details: {
    objectiveName: string;
    mirrorResult: string;
    entityId: string | null;
    isSimulated: boolean;
  };
}

export type HcsRecordType =
  | "Objective definition"
  | "Financial state snapshot"
  | "Evidence acquisition"
  | "Strategy selection"
  | "Independent verification"
  | "Financial authorization"
  | "Execution result"
  | "Recovery decision"
  | "Final settlement"
  | "Post-execution evaluation";

export interface HcsAuditRecordRow {
  id: string;
  recordType: HcsRecordType;
  objectiveId: string | null;
  objectiveName: string;
  hcsTopicId: string | null;
  sequenceNumber: number | null;
  consensusTimestamp: string | null;
  localRecordHash: string;
  hcsAnchoredHash: string | null;
  verificationStatus: "Verified Anchored" | "Pending HCS Anchor" | "Unverified";
  timestampIso: string;
  isSimulated: boolean;
  details: {
    recordedDecision: string;
    supportingEvidenceRefs: string[];
    applicablePolicy: string;
    strategyId: string | null;
    txReferences: string[];
    integrityNote: string;
  };
}

export interface PostExecutionEvaluationRow {
  id: string;
  objectiveId: string | null;
  objectiveName: string;
  predictedCostLabel: string;
  actualCostLabel: string;
  predictedTimeLabel: string;
  actualTimeLabel: string;
  expectedSettlementLabel: string;
  actualSettlementLabel: string;
  estimatedRegretLabel: string;
  modelUpdateStatus: string;
  isSimulated: boolean;
}

export interface ActivityAuditModel {
  isDemo: boolean;
  hcsEngineAvailable: boolean;
  txFeedStatus: "ready" | "unavailable" | "error" | "simulated" | "loading";
  metrics: {
    totalEvents: number;
    verifiedRecords: number;
    pendingOperations: number;
    failedOperations: number;
  };
  objectives: Array<{ id: string; name: string }>;
  networks: string[];
  events: ActivityEventRow[];
  transactions: TransactionRecordRow[];
  auditRecords: HcsAuditRecordRow[];
  evaluations: PostExecutionEvaluationRow[];
}

function deterministicLocalHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const p2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `local-sha256-stub:${p1}${p2}`;
}

export function buildActivityAuditModel(params: {
  workspace: TreasuryWorkspace;
  wallets: ConnectedWallet;
  hederaInspection: HederaAccountInspection | null;
  unichainInspection: UnichainAccountInspection | null;
  hederaTxFeed: HederaTransactionFeed | null;
  storedObjectives?: StoredFinancialObjective[];
  storedObligations?: StoredTreasuryObligation[];
  storedProviders?: StoredTrustProvider[];
  storedPolicyHistory?: PolicyChangeRecord[];
}): ActivityAuditModel {
  const {
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    hederaTxFeed,
    storedObjectives = [],
    storedObligations = [],
    storedProviders = [],
    storedPolicyHistory = [],
  } = params;

  const isDemo = workspace.mode === "demo";
  const hederaNet = HEDERA_NETWORKS[workspace.environment];
  const unichainNet =
    UNICHAIN_NETWORKS[workspace.externalFundingEnvironment ?? "unichain-sepolia"];

  const intel = buildIntelligenceWorkspaceModel({
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    selectedObjectiveId: null,
    storedObjectives,
  });

  const lab = buildStrategyLabModel({
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    selectedObjectiveId: null,
    storedObjectives,
  });

  const userObjectives = getObjectivesForWorkspace(
    workspace,
    storedObjectives,
    false
  );
  const userProviders = storedProviders.filter(
    (p) =>
      p.workspaceId === workspace.id &&
      p.mode === workspace.mode &&
      p.environment === workspace.environment
  );
  const userObligations = storedObligations.filter(
    (o) =>
      o.workspaceId === workspace.id &&
      o.mode === workspace.mode &&
      o.environment === workspace.environment
  );

  const events: ActivityEventRow[] = [];
  const policyLabel = `Max ${workspace.policy.maxPerOperationUsdc} USDC/op · ${workspace.policy.maxDailySpendUsdc} USDC/day`;

  // 1. Real user-created objectives
  for (const obj of userObjectives) {
    const fin = toFinancialObjective(obj);
    events.push({
      id: `evt-obj-${obj.id}`,
      eventType: "Financial objective created",
      description: `Defined target ${formatObjectiveAmount(fin)} on ${hederaNet.shortName}`,
      objectiveId: obj.id,
      objectiveName: obj.name,
      networkName: hederaNet.name,
      timestampIso: obj.createdAt,
      status: obj.status === "completed" ? "Verified" : "Recorded",
      isSimulated: isDemo,
      details: {
        sourceModule: "Objective Creation",
        policyContext: `Cap ${obj.constraints.maxExecutionCostUsdc} USDC/op · Cross-chain ${
          obj.constraints.allowCrossChainFunding ? "enabled" : "off"
        }`,
        evidenceRef: null,
        txIdentifier: null,
        explorerUrl: null,
      },
    });
  }

  // 2. Provider authorization updates from Trust Center
  for (const prov of userProviders) {
    events.push({
      id: `evt-prov-${prov.id}`,
      eventType: "Provider authorization changed",
      description: `${prov.ensName} workspace permission set to ${prov.authorizationStatus}`,
      objectiveId: null,
      objectiveName: "Workspace Trust Policy",
      networkName: "Ethereum / Workspace",
      timestampIso: prov.updatedAt,
      status:
        prov.authorizationStatus === "Revoked"
          ? "Failed"
          : prov.authorizationStatus === "Authorized"
            ? "Verified"
            : "Pending",
      isSimulated: isDemo,
      details: {
        sourceModule: "Trust Center",
        policyContext: prov.authorizationScope,
        evidenceRef: prov.id,
        txIdentifier: null,
        explorerUrl: null,
      },
    });
  }

  // 3. Treasury obligation lifecycle events
  for (const obl of userObligations) {
    events.push({
      id: `evt-obl-${obl.id}`,
      eventType: "Financial authorization requested",
      description:
        obl.status === "cancelled"
          ? `Cancelled planning obligation "${obl.name}"`
          : `Scheduled obligation "${obl.name}" (${obl.amountFormatted} ${obl.asset})`,
      objectiveId: null,
      objectiveName: obl.name,
      networkName: hederaNet.name,
      timestampIso: obl.updatedAt,
      status: obl.status === "cancelled" ? "Failed" : "Recorded",
      isSimulated: isDemo,
      details: {
        sourceModule: "Treasury Obligations",
        policyContext: `Destination ${obl.destinationAccountId} (planning record only)`,
        evidenceRef: null,
        txIdentifier: null,
        explorerUrl: null,
      },
    });
  }

  // 3b. Recorded policy/permission edits from Settings
  for (const pol of storedPolicyHistory.filter(
    (p) =>
      p.workspaceId === workspace.id &&
      p.mode === workspace.mode &&
      p.environment === workspace.environment
  )) {
    events.push({
      id: `evt-${pol.id}`,
      eventType: "Financial authorization requested",
      description: `${pol.fieldLabel}: ${pol.previousValue} -> ${pol.updatedValue}`,
      objectiveId: null,
      objectiveName: "Workspace Financial Policy",
      networkName: hederaNet.name,
      timestampIso: pol.timestampIso,
      status: "Recorded",
      isSimulated: isDemo,
      details: {
        sourceModule: "Settings & Permissions",
        policyContext: `Local change (${pol.authorizationRef ?? "Backend enforcement pending"})`,
        evidenceRef: null,
        txIdentifier: null,
        explorerUrl: null,
      },
    });
  }

  // 4. Genuine Hedera Mirror Node account transactions in live mode
  const transactions: TransactionRecordRow[] = [];
  if (!isDemo && hederaTxFeed?.status === "ready") {
    for (const tx of hederaTxFeed.transactions) {
      const ok = tx.result === "SUCCESS";
      transactions.push({
        id: `tx-mirror-${tx.transactionId}`,
        txType: tx.name === "CRYPTOTRANSFER" ? "Hedera ledger transfer" : tx.name,
        assetAndAmount: "Mirror Account Activity",
        networkName: hederaNet.name,
        transactionId: tx.transactionId,
        executionCostLabel: tx.chargedFeeHbar,
        timestampIso: tx.timestampIso,
        status: ok ? "Confirmed" : "Failed",
        explorerUrl: tx.explorerUrl,
        details: {
          objectiveName: "Workspace Account History",
          mirrorResult: tx.result,
          entityId: tx.entityId,
          isSimulated: false,
        },
      });

      events.push({
        id: `evt-tx-${tx.transactionId}`,
        eventType: ok ? "Settlement verified" : "Transaction submitted",
        description: `${tx.name} on ${hederaNet.shortName} (${tx.result})`,
        objectiveId: null,
        objectiveName: workspace.settlementAccountId,
        networkName: hederaNet.name,
        timestampIso: tx.timestampIso,
        status: ok ? "Verified" : "Failed",
        isSimulated: false,
        details: {
          sourceModule: "Hedera Mirror Node",
          policyContext: `Fee charged: ${tx.chargedFeeHbar}`,
          evidenceRef: null,
          txIdentifier: tx.transactionId,
          explorerUrl: tx.explorerUrl,
        },
      });
    }
  }

  // 5. Demo simulated events & sample schema rows (strictly flagged isSimulated: true)
  if (isDemo && intel.selectedObjective) {
    const obj = intel.selectedObjective;
    const chosenStrat = lab.candidates.find((c) => c.selectionStatus === "Selected");
    events.push(
      {
        id: "demo-evt-investigate",
        eventType: "Agent investigation completed",
        description: `Identified ${formatObjectiveAmount(obj)} gap against Hedera liquidity`,
        objectiveId: obj.id,
        objectiveName: obj.name,
        networkName: hederaNet.name,
        timestampIso: workspace.updatedAt,
        status: "Simulated",
        isSimulated: true,
        details: {
          sourceModule: "Agent Intelligence",
          policyContext: policyLabel,
          evidenceRef: "demo-ev-mirror",
          txIdentifier: null,
          explorerUrl: null,
        },
      },
      {
        id: "demo-evt-strategy",
        eventType: "Strategy selected",
        description: chosenStrat
          ? `Proposed "${chosenStrat.name}" (${chosenStrat.estimatedCostLabel})`
          : "Sample strategy comparison ready",
        objectiveId: obj.id,
        objectiveName: obj.name,
        networkName:
          chosenStrat?.category === "hedera_local"
            ? hederaNet.name
            : `${hederaNet.shortName} + ${unichainNet.shortName}`,
        timestampIso: workspace.updatedAt,
        status: "Simulated",
        isSimulated: true,
        details: {
          sourceModule: "Strategy Lab",
          policyContext: policyLabel,
          evidenceRef: "demo-ev-x402",
          txIdentifier: null,
          explorerUrl: null,
        },
      },
      {
        id: "demo-evt-evidence",
        eventType: "Financial evidence acquired",
        description: "Sample EVSI relay telemetry probe evaluated (0.12 USDC simulated)",
        objectiveId: obj.id,
        objectiveName: obj.name,
        networkName: unichainNet.name,
        timestampIso: workspace.updatedAt,
        status: "Simulated",
        isSimulated: true,
        details: {
          sourceModule: "Trust Center / EVSI",
          policyContext: `Intel cap ${workspace.policy.maxIntelligenceBudgetUsdc} USDC`,
          evidenceRef: "demo-ev-x402",
          txIdentifier: null,
          explorerUrl: null,
        },
      },
      {
        id: "demo-evt-auth",
        eventType: "Financial authorization requested",
        description: "Awaiting explicit human signature before execution",
        objectiveId: obj.id,
        objectiveName: obj.name,
        networkName: hederaNet.name,
        timestampIso: workspace.updatedAt,
        status: "Awaiting Auth",
        isSimulated: true,
        details: {
          sourceModule: "Cross-Chain Execution",
          policyContext: policyLabel,
          evidenceRef: null,
          txIdentifier: null,
          explorerUrl: null,
        },
      }
    );

    if (chosenStrat) {
      transactions.push({
        id: "demo-tx-unsubmitted",
        txType:
          chosenStrat.category === "hedera_local"
            ? "Local DeFi operation"
            : "Cross-chain transfer",
        assetAndAmount: formatObjectiveAmount(obj),
        networkName: chosenStrat.fundingSource,
        transactionId: null,
        executionCostLabel: `${chosenStrat.estimatedCostLabel}`,
        timestampIso: workspace.updatedAt,
        status: "Simulated Schema",
        explorerUrl: null,
        details: {
          objectiveName: obj.name,
          mirrorResult: "Unsubmitted — awaiting human authorization",
          entityId: workspace.settlementAccountId,
          isSimulated: true,
        },
      });
    }
  }

  // Sort chronological newest first
  events.sort(
    (a, b) => Date.parse(b.timestampIso) - Date.parse(a.timestampIso)
  );

  // Build Honest Local Audit Records (Pending HCS Anchor — NEVER fake HCS topic IDs or consensus hashes)
  const auditRecords: HcsAuditRecordRow[] = [];
  for (const obj of intel.objectives) {
    const localHash = deterministicLocalHash(
      `${obj.id}:${obj.amountMicro.toString()}:${obj.deadlineIso}:${workspace.settlementAccountId}`
    );
    auditRecords.push({
      id: `aud-${obj.id}`,
      recordType:
        isDemo && obj.id === "demo-obj-shortfall"
          ? "Strategy selection"
          : "Objective definition",
      objectiveId: obj.id,
      objectiveName: obj.name,
      hcsTopicId: null,
      sequenceNumber: null,
      consensusTimestamp: null,
      localRecordHash: localHash,
      hcsAnchoredHash: null,
      verificationStatus: "Pending HCS Anchor",
      timestampIso: obj.stored?.createdAt ?? workspace.updatedAt,
      isSimulated: isDemo && !obj.stored,
      details: {
        recordedDecision:
          isDemo && intel.decision && obj.id === intel.selectedObjective?.id
            ? intel.decision.strategyName
            : `Target ${formatObjectiveAmount(obj)} by ${obj.deadlineIso}`,
        supportingEvidenceRefs: intel.evidence.map((e) => e.id),
        applicablePolicy: policyLabel,
        strategyId:
          isDemo && obj.id === intel.selectedObjective?.id
            ? intel.decision?.strategyId ?? null
            : null,
        txReferences: [],
        integrityNote:
          "HCS publishing backend offline in Phase 03.11. HCS anchoring records data integrity and ordering without proving financial correctness.",
      },
    });
  }

  // Post-Execution Evaluation (Decision Regret Engine / Adaptive World Model slots)
  const evaluations: PostExecutionEvaluationRow[] = [];
  if (intel.selectedObjective) {
    const chosenStrat =
      lab.candidates.find((c) => c.selectionStatus === "Selected") ?? null;
    evaluations.push({
      id: `eval-${intel.selectedObjective.id}`,
      objectiveId: intel.selectedObjective.id,
      objectiveName: intel.selectedObjective.name,
      predictedCostLabel: chosenStrat?.estimatedCostLabel ?? "Unknown",
      actualCostLabel: "Unknown (Unsubmitted)",
      predictedTimeLabel: chosenStrat?.estimatedDeliveryLabel ?? "Unknown",
      actualTimeLabel: "Pending settlement",
      expectedSettlementLabel: formatObjectiveAmount(intel.selectedObjective),
      actualSettlementLabel:
        intel.availableSettlementUsdcMicro !== null
          ? `${formatObjectiveAmount({
              amountMicro: intel.availableSettlementUsdcMicro,
              asset: "USDC",
            })} currently verified`
          : "Unavailable",
      estimatedRegretLabel: "Pending execution completion",
      modelUpdateStatus: "No updates — Decision Regret Engine offline (Phase 03.11)",
      isSimulated: isDemo,
    });
  }

  const verifiedRecords =
    events.filter((e) => e.status === "Verified").length +
    auditRecords.filter((a) => a.verificationStatus === "Verified Anchored")
      .length;
  const pendingOperations =
    events.filter(
      (e) => e.status === "Pending" || e.status === "Awaiting Auth"
    ).length + auditRecords.length;
  const failedOperations = events.filter((e) => e.status === "Failed").length;

  const uniqueNetworks = Array.from(
    new Set([
      hederaNet.name,
      ...(workspace.externalFundingAccountAddress ? [unichainNet.name] : []),
      ...events.map((e) => e.networkName),
    ])
  );

  return {
    isDemo,
    hcsEngineAvailable: false,
    txFeedStatus: isDemo ? "simulated" : hederaTxFeed?.status ?? "loading",
    metrics: {
      totalEvents: events.length,
      verifiedRecords,
      pendingOperations,
      failedOperations,
    },
    objectives: intel.objectives.map((o) => ({ id: o.id, name: o.name })),
    networks: uniqueNetworks,
    events,
    transactions,
    auditRecords,
    evaluations,
  };
}

export function serializeActivityCsv(model: ActivityAuditModel): string {
  const esc = (val: string) => `"${val.replace(/"/g, '""')}"`;
  const lines = [
    ["Kind", "Type", "Description", "Objective", "Network", "Timestamp", "Status", "Simulated"]
      .map(esc)
      .join(","),
  ];
  for (const e of model.events) {
    lines.push(
      [
        "Event",
        e.eventType,
        e.description,
        e.objectiveName,
        e.networkName,
        e.timestampIso,
        e.status,
        String(e.isSimulated),
      ]
        .map(esc)
        .join(",")
    );
  }
  for (const r of model.auditRecords) {
    lines.push(
      [
        "HCS Audit",
        r.recordType,
        r.details.recordedDecision,
        r.objectiveName,
        "Hedera Consensus",
        r.timestampIso,
        r.verificationStatus,
        String(r.isSimulated),
      ]
        .map(esc)
        .join(",")
    );
  }
  return lines.join("\n");
}
