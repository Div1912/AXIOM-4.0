import assert from "node:assert/strict";
import test from "node:test";
import {
  DISCONNECTED_WALLETS,
  installMockBrowserGlobals,
  loadSource,
} from "./helpers/test-env.mjs";

installMockBrowserGlobals();
const settingsMod = await loadSource("src/lib/settings-model.ts");
const objectivesMod = await loadSource("src/lib/objectives.ts");
const activityMod = await loadSource("src/lib/activity-audit.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.12 financial permissions, non-delegation default, policy clamping, and audit sync", () => {
  const workspace = {
    id: "ws_settings_test",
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
    policy: {
      ...DEFAULT_FINANCIAL_POLICY,
      allowCrossChainFunding: true,
      allowMixedFunding: true,
      allowUniswapSourcing: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
      boundAccountId: "0.0.4829100",
    },
    completedOnboarding: true,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  };

  const baseDraft = settingsMod.createSettingsDraft(
    workspace,
    settingsMod.DEFAULT_APP_PREFERENCES,
    false
  );

  const invalidErrs = settingsMod.validateSettingsDraft({
    ...baseDraft,
    maxPerOperationUsdc: "200",
    maxDailySpendUsdc: "100",
    maxExecutionCostUsdc: "250",
    maxSlippageBps: "1500",
    externalFundingAccountAddress: "",
  });
  assert.ok(invalidErrs.length >= 4);

  const tightenedDraft = {
    ...baseDraft,
    maxExecutionCostUsdc: "3",
    maxSlippageBps: "35",
    minTreasuryReserveUsdc: "15",
    executionPaused: true,
  };
  assert.equal(settingsMod.validateSettingsDraft(tightenedDraft).length, 0);

  const saveResult = settingsMod.buildNextWorkspaceFromDraft(
    workspace,
    tightenedDraft,
    "2026-12-05T09:30:00.000Z"
  );
  assert.equal(saveResult.nextWorkspace.policy.delegatedExecutionRequested, false);
  assert.ok(saveResult.changes.length >= 4);

  const objErrs = objectivesMod.validateObjectiveSubmission({
    workspace: saveResult.nextWorkspace,
    name: "Over Limit Goal",
    targetAmount: "100",
    asset: "USDC",
    deadlineIso: new Date(Date.now() + 600_000).toISOString(),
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
    isDraft: false,
  });
  assert.ok(objErrs.length >= 4);

  const envChange = settingsMod.buildNextWorkspaceFromDraft(
    workspace,
    { ...baseDraft, environment: "mainnet" },
    "2026-12-05T09:31:00.000Z"
  );
  assert.equal(envChange.envOrAccountChanged, true);
  assert.equal(envChange.nextWorkspace.policy.allowCrossChainFunding, false);
  assert.equal(envChange.nextWorkspace.policy.boundAccountId, null);

  const actModel = activityMod.buildActivityAuditModel({
    workspace: saveResult.nextWorkspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    hederaTxFeed: null,
    storedObjectives: [],
    storedObligations: [],
    storedProviders: [],
    storedPolicyHistory: saveResult.changes,
  });
  assert.ok(
    actModel.events.some(
      (e) =>
        e.details.sourceModule === "Settings & Permissions" &&
        e.description.includes("Max Execution Cost")
    )
  );
});
