import assert from "node:assert/strict";
import test from "node:test";
import {
  DISCONNECTED_WALLETS,
  installMockBrowserGlobals,
  loadSource,
} from "./helpers/test-env.mjs";

installMockBrowserGlobals();
const tm = await loadSource("src/lib/treasury-management.ts");
const ov = await loadSource("src/lib/treasury-overview.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.08 treasury allocation math, obligation validation, and overview sync", () => {
  const liveWs = {
    id: "ws_tm_live",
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
  const nowMs = Date.UTC(2026, 11, 5, 4, 0, 0);

  const failedModel = tm.buildTreasuryManagementModel({
    workspace: liveWs,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: {
      accountId: liveWs.settlementAccountId,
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
      error: "RPC error",
    },
    unichainInspection: null,
    storedObjectives: [],
    storedObligations: [],
    referenceNowMs: nowMs,
  });
  assert.equal(failedModel.metrics.totalTreasuryUsdMicro, null);
  assert.equal(failedModel.assets[0].balanceFormatted, "Unavailable");

  const badVal = tm.validateObligationInput({
    name: " ",
    amountRaw: "-10",
    asset: "USDC",
    destinationAccountId: "invalid-id",
    deadlineIso: new Date(nowMs - 60_000).toISOString(),
    nowMs,
  });
  assert.equal(badVal.valid, false);
  assert.equal(badVal.errors.length, 4);

  const goodVal = tm.validateObligationInput({
    name: "Q4 Settlement",
    amountRaw: "40.5",
    asset: "USDC",
    destinationAccountId: "0.0.4829100",
    deadlineIso: new Date(nowMs + 3600_000).toISOString(),
    nowMs,
  });
  assert.equal(goodVal.valid, true);
  assert.equal(goodVal.amountBaseUnits, 40_500_000n);

  const oblEarlier = {
    id: "obl_1",
    workspaceId: liveWs.id,
    mode: "wallet",
    environment: "testnet",
    name: "Earlier Tranche",
    asset: "USDC",
    amountBaseUnits: "50000000",
    amountFormatted: "50.00",
    settlementNetwork: "hedera",
    destinationAccountId: "0.0.4829100",
    deadlineIso: new Date(nowMs + 1800_000).toISOString(),
    status: "active",
    createdAt: "2026-12-05T03:00:00.000Z",
    updatedAt: "2026-12-05T03:00:00.000Z",
  };
  const oblLater = {
    ...oblEarlier,
    id: "obl_2",
    name: "Later Tranche",
    amountBaseUnits: "60000000",
    amountFormatted: "60.00",
    deadlineIso: new Date(nowMs + 7200_000).toISOString(),
  };
  const committedObjective = {
    id: "obj_comm",
    workspaceId: liveWs.id,
    mode: "wallet",
    environment: "testnet",
    name: "Executing Commit",
    description: "",
    objectiveType: "target_settlement_balance",
    settlementNetwork: "testnet",
    settlementAccountId: "0.0.4829100",
    asset: "USDC",
    targetAmountBaseUnits: "20000000",
    targetAmountFormatted: "20",
    deadlinePreset: "1h",
    deadlineIso: new Date(nowMs + 3600_000).toISOString(),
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
    status: "executing",
    createdAt: "2026-12-05T03:00:00.000Z",
    updatedAt: "2026-12-05T03:00:00.000Z",
  };

  const readyHedera = {
    accountId: "0.0.4829100",
    network: "testnet",
    status: "ready",
    existsOnNetwork: true,
    evmAddress: "0x0",
    hbarBalance: "100.00",
    usdcBalance: "100.00",
    hbarTinybars: "10000000000",
    usdcBaseUnits: "100000000",
    usdcAssociated: true,
    associatedTokenCount: 1,
    otherTokens: [],
    fetchedAt: "2026-12-05T03:55:00.000Z",
    error: null,
  };

  const readyModel = tm.buildTreasuryManagementModel({
    workspace: liveWs,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: readyHedera,
    unichainInspection: {
      address: "0x71C9A4E2F3B1084D00E93B52A7D491B8C9029A4E",
      network: "unichain-sepolia",
      status: "ready",
      nativeEthBalance: "0.50",
      usdcBalance: "240.00",
      nativeWei: "500000000000000000",
      usdcBaseUnits: "240000000",
      fetchedAt: "2026-12-05T03:55:00.000Z",
      error: null,
    },
    storedObjectives: [committedObjective],
    storedObligations: [oblEarlier, oblLater],
    referenceNowMs: nowMs,
  });

  assert.equal(readyModel.metrics.totalTreasuryUsdMicro, 340_000_000n);
  assert.equal(readyModel.metrics.committedCapitalUsdcMicro, 20_000_000n);
  assert.equal(readyModel.metrics.reservedCapitalUsdcMicro, 80_000_000n);
  assert.equal(readyModel.metrics.availableCapitalUsdcMicro, 0n);

  tm.saveStoredObligation(oblEarlier);
  const ovModel = ov.buildTreasuryOverviewModel({
    workspace: liveWs,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: readyHedera,
    unichainInspection: null,
    accountChangeNotice: null,
    storedObjectives: [committedObjective],
    storedObligations: tm.getAllStoredObligationsSnapshot(),
  });
  assert.equal(ovModel.upcomingObligationsMicro, 50_000_000n);
  assert.equal(ovModel.obligations[0].status, "funded");
});
