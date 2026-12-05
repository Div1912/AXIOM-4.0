import assert from "node:assert/strict";
import test from "node:test";
import { DISCONNECTED_WALLETS, loadSource } from "./helpers/test-env.mjs";

const execMod = await loadSource("src/lib/execution-model.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.09 cross-chain execution offline honesty, isolation, and zero fake tx hashes", () => {
  const liveWs = {
    id: "ws_exec_live",
    name: "Live Treasury",
    environment: "testnet",
    settlementNetwork: "hedera",
    settlementAccountId: "0.0.4829100",
    externalFundingNetwork: "unichain",
    externalFundingEnvironment: "unichain-sepolia",
    externalFundingAccountAddress: "0x71C9A4E2F3B1084D00E93B52A7D491B8C9029A4E",
    defaultSettlementAsset: "USDC",
    displayCurrency: "USD",
    mode: "wallet",
    policy: { ...DEFAULT_FINANCIAL_POLICY },
    completedOnboarding: true,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  };
  const liveObj = {
    id: "obj_exec_1",
    workspaceId: liveWs.id,
    mode: "wallet",
    environment: "testnet",
    name: "Target 80 USDC Settlement",
    description: "",
    objectiveType: "target_settlement_balance",
    settlementNetwork: "testnet",
    settlementAccountId: "0.0.4829100",
    asset: "USDC",
    targetAmountBaseUnits: "80000000",
    targetAmountFormatted: "80",
    deadlinePreset: "1h",
    deadlineIso: "2026-12-05T12:00:00.000Z",
    constraints: {
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 0.5,
      maxCapitalExpenditureUsdc: 100,
      maxSlippageBps: 50,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "mixed"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
    status: "created",
    createdAt: "2026-12-05T08:00:00.000Z",
    updatedAt: "2026-12-05T08:00:00.000Z",
  };

  const liveFailed = execMod.buildExecutionModel({
    workspace: liveWs,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: {
      accountId: "0.0.4829100",
      network: "testnet",
      status: "error",
      existsOnNetwork: null,
      evmAddress: null,
      hbarBalance: null,
      usdcBalance: null,
      hbarTinybars: null,
      usdcBaseUnits: null,
      usdcAssociated: null,
      associatedTokenCount: null,
      otherTokens: [],
      fetchedAt: null,
      error: "Mirror down",
    },
    unichainInspection: null,
    selectedObjectiveId: "obj_exec_1",
    selectedStrategyId: null,
    storedObjectives: [liveObj],
  });
  assert.equal(liveFailed.executionEngineAvailable, false);
  assert.equal(liveFailed.statusLabel, "Backend Offline");
  assert.equal(liveFailed.metrics.verifiedSettlementLabel, "Unavailable");
  assert.equal(liveFailed.settlementRecord.txReferences.length, 0);
  assert.equal(liveFailed.authorization.canAuthorizeLocally, false);

  const demoWs = {
    ...liveWs,
    id: "ws_exec_demo",
    mode: "demo",
    policy: {
      ...DEFAULT_FINANCIAL_POLICY,
      allowCrossChainFunding: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
    },
  };

  const demoLocal = execMod.buildExecutionModel({
    workspace: demoWs,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: "demo-obj-shortfall",
    selectedStrategyId: "demo-obj-shortfall-hedera-local",
    storedObjectives: [],
  });
  assert.equal(
    demoLocal.timeline.some((s) => s.id === "step-bridge-transfer"),
    false
  );

  const demoCross = execMod.buildExecutionModel({
    workspace: demoWs,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: "demo-obj-shortfall",
    selectedStrategyId: "demo-obj-shortfall-cross-chain",
    storedObjectives: [],
  });
  assert.ok(
    demoCross.capitalFlow.routeDisclaimer.includes("not cross-chain bridging")
  );
  for (const step of demoCross.timeline) {
    assert.equal(step.details.transactionId, null);
    assert.equal(step.details.explorerUrl, null);
  }
});
