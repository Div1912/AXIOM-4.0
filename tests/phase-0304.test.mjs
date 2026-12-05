import assert from "node:assert/strict";
import test from "node:test";
import { DISCONNECTED_WALLETS, loadSource } from "./helpers/test-env.mjs";

const intel = await loadSource("src/lib/intelligence-workspace.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.04 live offline honesty, Hedera settlement isolation, and demo timeline", () => {
  const baseWorkspace = {
    id: "ws_intel_test",
    name: "Live Treasury",
    environment: "testnet",
    settlementNetwork: "hedera",
    settlementAccountId: "0.0.4829100",
    defaultSettlementAsset: "USDC",
    externalFundingNetwork: "unichain",
    externalFundingEnvironment: "unichain-sepolia",
    externalFundingAccountAddress: "0x71C9A4E2F3B1084D00E93B52A7D491B8C9029A4E",
    displayCurrency: "USD",
    mode: "wallet",
    policy: DEFAULT_FINANCIAL_POLICY,
    completedOnboarding: true,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  };

  const wallets = {
    ...DISCONNECTED_WALLETS,
    hedera: {
      ...DISCONNECTED_WALLETS.hedera,
      connected: true,
      status: "connected",
      walletId: "hashpack",
      walletName: "HashPack",
      accountId: "0.0.4829100",
      network: "testnet",
      sessionTopic: "topic",
    },
  };

  const liveModel = intel.buildIntelligenceWorkspaceModel({
    workspace: baseWorkspace,
    wallets,
    hederaInspection: {
      accountId: "0.0.4829100",
      network: "testnet",
      status: "ready",
      existsOnNetwork: true,
      evmAddress: "0x0",
      hbarBalance: "100.00",
      usdcBalance: "15.00",
      hbarTinybars: "10000000000",
      usdcBaseUnits: "15000000",
      usdcAssociated: true,
      associatedTokenCount: 1,
      otherTokens: [],
      fetchedAt: "2026-12-05T00:10:00.000Z",
      error: null,
    },
    unichainInspection: {
      address: "0x71C9A4E2F3B1084D00E93B52A7D491B8C9029A4E",
      network: "unichain-sepolia",
      status: "ready",
      nativeEthBalance: "0.50",
      usdcBalance: "240.00",
      nativeWei: "500000000000000000",
      usdcBaseUnits: "240000000",
      fetchedAt: "2026-12-05T00:10:00.000Z",
      error: null,
    },
    selectedObjectiveId: null,
  });

  assert.equal(liveModel.isDemo, false);
  assert.equal(liveModel.agentAvailability, "backend_unavailable");
  assert.equal(liveModel.objectives.length, 0);
  assert.equal(liveModel.execution.txReferences.length, 0);
  assert.equal(liveModel.execution.hcsAuditRef, null);
  assert.equal(liveModel.availableSettlementUsdcMicro, 15_000_000n);
  assert.equal(liveModel.externalUnichainUsdcMicro, 240_000_000n);

  const demoFirst = intel.buildIntelligenceWorkspaceModel({
    workspace: { ...baseWorkspace, mode: "demo" },
    wallets,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
  });
  assert.equal(demoFirst.isDemo, true);
  assert.equal(demoFirst.timeline.length, 8);
  assert.equal(demoFirst.authorizationRequest?.canAuthorizeInClient, false);

  const demoSecond = intel.buildIntelligenceWorkspaceModel({
    workspace: { ...baseWorkspace, mode: "demo" },
    wallets,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: "demo-obj-floor",
  });
  assert.equal(demoSecond.remainingShortfallMicro, 80_000_000n);

  const reply = intel.buildDemoObjectiveReply({
    question: "How will AXIOM recover if the selected strategy fails?",
    objective: demoSecond.selectedObjective,
    shortfallMicro: demoSecond.remainingShortfallMicro,
    availableMicro: demoSecond.availableSettlementUsdcMicro,
    workspace: { ...baseWorkspace, mode: "demo" },
  });
  assert.equal(reply.simulated, true);
  assert.ok(reply.content.includes("$80.00"));
});
