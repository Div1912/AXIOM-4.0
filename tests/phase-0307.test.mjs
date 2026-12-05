import assert from "node:assert/strict";
import test from "node:test";
import { DISCONNECTED_WALLETS, loadSource } from "./helpers/test-env.mjs";

const twinMod = await loadSource("src/lib/digital-twin.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.07 digital twin offline honesty, stress presets, and unknown deadline integrity", () => {
  const baseline = twinMod.getScenarioPresetConditions("baseline");
  const liveWorkspace = {
    id: "ws_live",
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

  const liveModel = twinMod.buildDigitalTwinModel({
    workspace: liveWorkspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
    selectedStrategyId: null,
    storedObjectives: [],
    conditions: baseline,
    referenceNowMs: Date.UTC(2026, 11, 5, 2, 0, 0),
  });
  assert.equal(liveModel.engineAvailable, false);
  assert.equal(liveModel.evaluations.length, 0);

  const demoWorkspace = {
    ...liveWorkspace,
    id: "ws_demo",
    mode: "demo",
    settlementAccountId: "0.0.9001001",
    externalFundingAccountAddress: "0x1111111111111111111111111111111111111111",
    externalFundingEnvironment: "unichain-sepolia",
    policy: {
      ...DEFAULT_FINANCIAL_POLICY,
      allowCrossChainFunding: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
    },
  };

  const baseModel = twinMod.buildDigitalTwinModel({
    workspace: demoWorkspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
    selectedStrategyId: null,
    storedObjectives: [],
    conditions: baseline,
    referenceNowMs: Date.UTC(2026, 11, 5, 2, 0, 0),
  });
  assert.equal(baseModel.engineAvailable, true);
  assert.equal(baseModel.selectedEvaluation?.overallFeasibility, "Passed");

  const bridgeModel = twinMod.buildDigitalTwinModel({
    workspace: demoWorkspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
    selectedStrategyId: null,
    storedObjectives: [],
    conditions: twinMod.getScenarioPresetConditions("bridge_delay"),
  });
  assert.equal(
    bridgeModel.evaluations.find((e) => e.candidate.category === "mixed")?.deadlineCompliance,
    "Failed"
  );
  assert.equal(
    bridgeModel.evaluations.find((e) => e.candidate.category === "hedera_local")?.deadlineCompliance,
    "Passed"
  );

  const revokedModel = twinMod.buildDigitalTwinModel({
    workspace: demoWorkspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
    selectedStrategyId: null,
    storedObjectives: [],
    conditions: twinMod.getScenarioPresetConditions("revoked_evidence"),
  });
  for (const ev of revokedModel.evaluations) {
    assert.equal(ev.policyCompliance, "Failed");
    assert.equal(ev.overallFeasibility, "Failed");
  }

  const unknownDlModel = twinMod.buildDigitalTwinModel({
    workspace: demoWorkspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: "obj_unknown_dl",
    selectedStrategyId: null,
    storedObjectives: [
      {
        id: "obj_unknown_dl",
        workspaceId: demoWorkspace.id,
        mode: "demo",
        environment: "testnet",
        name: "Unparsed Window Objective",
        description: "",
        objectiveType: "target_settlement_balance",
        settlementNetwork: "testnet",
        settlementAccountId: demoWorkspace.settlementAccountId,
        asset: "USDC",
        targetAmountBaseUnits: "50000000",
        targetAmountFormatted: "50.00 USDC",
        deadlinePreset: "custom",
        deadlineIso: "Q1-next-year",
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
        createdAt: "2026-12-05T00:00:00.000Z",
        updatedAt: "2026-12-05T00:00:00.000Z",
      },
    ],
    conditions: baseline,
  });
  assert.equal(unknownDlModel.selectedEvaluation?.deadlineCompliance, "Unknown");
  assert.equal(unknownDlModel.selectedEvaluation?.overallFeasibility, "Unknown");
});
