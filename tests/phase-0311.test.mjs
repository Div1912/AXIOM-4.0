import assert from "node:assert/strict";
import test from "node:test";
import { DISCONNECTED_WALLETS, loadSource } from "./helpers/test-env.mjs";

const actMod = await loadSource("src/lib/activity-audit.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.11 activity timeline, Mirror feed ingestion, zero fake HCS hashes, and CSV export", () => {
  const liveWs = {
    id: "ws_act_live",
    name: "Live Treasury",
    environment: "testnet",
    settlementNetwork: "hedera",
    settlementAccountId: "0.0.4829100",
    defaultSettlementAsset: "USDC",
    displayCurrency: "USD",
    mode: "wallet",
    policy: { ...DEFAULT_FINANCIAL_POLICY },
    completedOnboarding: true,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  };
  const liveObj = {
    id: "obj_live_1",
    workspaceId: liveWs.id,
    mode: "wallet",
    environment: "testnet",
    name: "Target 50 USDC",
    description: "",
    objectiveType: "target_settlement_balance",
    settlementNetwork: "testnet",
    settlementAccountId: "0.0.4829100",
    asset: "USDC",
    targetAmountBaseUnits: "50000000",
    targetAmountFormatted: "50",
    deadlinePreset: "1h",
    deadlineIso: "2026-12-05T12:00:00.000Z",
    constraints: {
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 0.5,
      maxCapitalExpenditureUsdc: 100,
      maxSlippageBps: 50,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: false,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local"],
      allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
    status: "created",
    createdAt: "2026-12-05T08:00:00.000Z",
    updatedAt: "2026-12-05T08:00:00.000Z",
  };

  const liveModel = actMod.buildActivityAuditModel({
    workspace: liveWs,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    hederaTxFeed: {
      status: "ready",
      transactions: [
        {
          transactionId: "0.0.4829100-1733376000-123456789",
          name: "CRYPTOTRANSFER",
          result: "SUCCESS",
          consensusTimestamp: "1733376000.123456789",
          timestampIso: "2024-12-05T05:20:00.000Z",
          chargedFeeHbar: "0.0001 HBAR",
          entityId: "0.0.4829100",
          explorerUrl:
            "https://hashscan.io/testnet/transaction/0.0.4829100-1733376000-123456789",
        },
      ],
      error: null,
    },
    storedObjectives: [liveObj],
    storedObligations: [],
    storedProviders: [],
  });

  assert.equal(liveModel.hcsEngineAvailable, false);
  assert.equal(liveModel.transactions.length, 1);
  assert.equal(liveModel.transactions[0].status, "Confirmed");
  for (const rec of liveModel.auditRecords) {
    assert.equal(rec.hcsTopicId, null);
    assert.equal(rec.sequenceNumber, null);
    assert.equal(rec.hcsAnchoredHash, null);
    assert.equal(rec.verificationStatus, "Pending HCS Anchor");
  }

  const demoModel = actMod.buildActivityAuditModel({
    workspace: { ...liveWs, id: "ws_act_demo", mode: "demo" },
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    hederaTxFeed: null,
    storedObjectives: [],
    storedObligations: [],
    storedProviders: [],
  });
  assert.equal(demoModel.transactions[0]?.transactionId, null);
  assert.equal(demoModel.evaluations[0]?.actualCostLabel, "Unknown (Unsubmitted)");

  const csv = actMod.serializeActivityCsv(demoModel);
  assert.ok(csv.includes('"Kind","Type","Description"'));
  assert.ok(csv.includes('"HCS Audit"'));
});
