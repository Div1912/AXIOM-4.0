import assert from "node:assert/strict";
import test from "node:test";
import {
  DISCONNECTED_WALLETS,
  installMockBrowserGlobals,
  loadSource,
} from "./helpers/test-env.mjs";

installMockBrowserGlobals();
const objectivesMod = await loadSource("src/lib/objectives.ts");
const overviewMod = await loadSource("src/lib/treasury-overview.ts");
const intelMod = await loadSource("src/lib/intelligence-workspace.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.05 objective extraction, validation, duplicate check, and overview/intel sync", () => {
  const extracted = objectivesMod.extractObjectiveFromPrompt(
    "I need 100 USDC on Hedera within 10 minutes."
  );
  assert.equal(extracted?.targetAmount, "100");
  assert.equal(extracted?.asset, "USDC");
  assert.equal(extracted?.deadlinePreset, "10m");
  assert.equal(objectivesMod.extractObjectiveFromPrompt("hello world"), null);
  assert.equal(objectivesMod.decimalToBaseUnits("100.25", 6), 100_250_000n);
  assert.equal(objectivesMod.decimalToBaseUnits("-5", 6), null);

  const workspace = {
    id: "ws_obj_test",
    name: "Live Treasury",
    environment: "testnet",
    settlementNetwork: "hedera",
    settlementAccountId: "0.0.4829100",
    defaultSettlementAsset: "USDC",
    displayCurrency: "USD",
    mode: "wallet",
    policy: {
      ...DEFAULT_FINANCIAL_POLICY,
      maxPerOperationUsdc: 50,
      maxDailySpendUsdc: 200,
      maxIntelligenceBudgetUsdc: 0.5,
      allowCrossChainFunding: false,
      requireHumanApproval: true,
    },
    completedOnboarding: true,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  };

  const baseConstraints = {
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
  };

  const policyViolations = objectivesMod.validateObjectiveSubmission({
    workspace,
    name: "Test Goal",
    targetAmount: "100",
    asset: "USDC",
    deadlineIso: new Date(Date.now() + 600_000).toISOString(),
    constraints: {
      ...baseConstraints,
      maxExecutionCostUsdc: 99,
      allowCrossChainFunding: true,
      requireHumanApproval: false,
    },
    isDraft: false,
  });
  assert.ok(policyViolations.length >= 3);

  const pastErr = objectivesMod.validateObjectiveSubmission({
    workspace,
    name: "Past Goal",
    targetAmount: "100",
    asset: "USDC",
    deadlineIso: new Date(Date.now() - 60_000).toISOString(),
    constraints: baseConstraints,
    isDraft: false,
  });
  assert.ok(pastErr.some((e) => e.toLowerCase().includes("future")));

  const objRecord = {
    id: "obj_1",
    workspaceId: workspace.id,
    name: "Reach 100 USDC on Hedera",
    description: "I need 100 USDC on Hedera within 10 minutes.",
    objectiveType: "target_settlement_balance",
    settlementNetwork: "testnet",
    settlementAccountId: "0.0.4829100",
    asset: "USDC",
    targetAmountBaseUnits: "100000000",
    targetAmountFormatted: "100",
    deadlinePreset: "10m",
    deadlineIso: new Date(Date.now() + 600_000).toISOString(),
    constraints: baseConstraints,
    status: "created",
    mode: "wallet",
    environment: "testnet",
    createdAt: "2026-12-05T02:00:00.000Z",
    updatedAt: "2026-12-05T02:00:00.000Z",
  };

  assert.equal(objectivesMod.saveStoredObjective(objRecord).saved, true);
  assert.equal(
    objectivesMod.saveStoredObjective({ ...objRecord, id: "obj_2_dup" }).duplicate,
    true
  );

  const allSaved = objectivesMod.getAllObjectivesSnapshot();
  assert.equal(
    objectivesMod.getObjectivesForWorkspace(
      { ...workspace, environment: "mainnet" },
      allSaved,
      true
    ).length,
    0
  );

  const hederaInspection = {
    accountId: "0.0.4829100",
    network: "testnet",
    status: "ready",
    existsOnNetwork: true,
    evmAddress: "0x0",
    hbarBalance: "100.00",
    usdcBalance: "20.00",
    hbarTinybars: "10000000000",
    usdcBaseUnits: "20000000",
    usdcAssociated: true,
    associatedTokenCount: 1,
    otherTokens: [],
    fetchedAt: "2026-12-05T02:01:00.000Z",
    error: null,
  };

  const overviewModel = overviewMod.buildTreasuryOverviewModel({
    workspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection,
    unichainInspection: null,
    accountChangeNotice: null,
    storedObjectives: allSaved,
  });
  assert.equal(overviewModel.objectives.length, 1);

  const intelModel = intelMod.buildIntelligenceWorkspaceModel({
    workspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection,
    unichainInspection: null,
    selectedObjectiveId: "obj_1",
    storedObjectives: allSaved,
  });
  assert.equal(intelModel.remainingShortfallMicro, 80_000_000n);
});
