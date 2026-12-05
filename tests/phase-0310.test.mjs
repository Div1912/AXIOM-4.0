import assert from "node:assert/strict";
import test from "node:test";
import {
  DISCONNECTED_WALLETS,
  installMockBrowserGlobals,
  loadSource,
} from "./helpers/test-env.mjs";

installMockBrowserGlobals();
const trustMod = await loadSource("src/lib/trust-center.ts");
const labMod = await loadSource("src/lib/strategy-lab.ts");
const intelMod = await loadSource("src/lib/intelligence-workspace.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.10 ENS Trust Center validation, non-fabrication, and revocation propagation", async () => {
  const liveWs = {
    id: "ws_trust_live",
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
      maxIntelligenceBudgetUsdc: 0.5,
    },
    completedOnboarding: true,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  };

  const liveModel = trustMod.buildTrustCenterModel({
    workspace: liveWs,
    storedObjectives: [],
    storedProviders: [],
  });
  assert.equal(liveModel.ensBackendAvailable, false);
  assert.equal(liveModel.spending.verifiedPurchaseCount, 0);
  assert.equal(liveModel.spending.rows.length, 0);
  assert.equal(liveModel.spending.remainingBudgetUsdc, 0.5);
  assert.equal(liveModel.providers[0].reliabilityLabel, null);

  const badProv = trustMod.validateNewProviderInput({
    ensName: "badname",
    supportedEndpoint: "ftp://invalid",
    maxPriceRaw: "2.0",
    policyIntelCapUsdc: 0.5,
    authorizationScope: "",
  });
  assert.equal(badProv.valid, false);
  assert.equal(badProv.errors.length, 4);

  const draftEnsRes = await trustMod.resolveEnsProviderIdentity("oracle.ensv2.example");
  assert.equal(draftEnsRes.ensResolutionStatus, "Pending Verification");
  assert.equal(draftEnsRes.resolvedAddress, null);

  const demoWs = {
    ...liveWs,
    id: "ws_trust_demo",
    mode: "demo",
    policy: {
      ...liveWs.policy,
      allowCrossChainFunding: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
    },
  };

  trustMod.saveStoredProvider({
    id: "demo-prov-x402",
    workspaceId: demoWs.id,
    mode: "demo",
    environment: "testnet",
    ensName: "ens-unverified.example",
    resolvedAddress: null,
    serviceCategory: "Bridge Relay Telemetry",
    supportedEndpoint: "https://relay-probe.example/v1/quote",
    maxPurchasePriceUsdc: 0.15,
    authorizationScope: "Sample EVSI probe (read-only)",
    authorizationStatus: "Revoked",
    ensResolutionStatus: "Unresolved",
    ensStandardNote: "Revoked locally",
    lastVerifiedAt: null,
    createdAt: demoWs.createdAt,
    updatedAt: "2026-12-05T09:15:00.000Z",
  });

  const allStored = trustMod.getAllStoredProvidersSnapshot();
  const revokedIds = trustMod.getRevokedProviderIdentities(demoWs, allStored);
  assert.ok(revokedIds.includes("ens-unverified.example"));

  const demoTrustModel = trustMod.buildTrustCenterModel({
    workspace: demoWs,
    storedObjectives: [],
    storedProviders: allStored,
  });
  assert.equal(
    demoTrustModel.evidence.find((e) => e.id === "demo-ev-x402")?.verificationStatus,
    "Revoked"
  );
  assert.ok(demoTrustModel.invalidatedImpacts.length >= 1);

  const syncedIntel = intelMod.buildIntelligenceWorkspaceModel({
    workspace: demoWs,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
    storedObjectives: [],
    trustRevokedIdentities: revokedIds,
  });
  assert.equal(
    syncedIntel.evidence.find((e) => e.id === "demo-ev-x402")?.freshnessLabel,
    "REVOKED in Trust Center"
  );

  const syncedLab = labMod.buildStrategyLabModel({
    workspace: demoWs,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
    storedObjectives: [],
    trustRevokedIdentities: revokedIds,
  });
  assert.equal(
    syncedLab.candidates
      .find((c) => c.category === "mixed")
      ?.checks.find((c) => c.id === "c7")?.status,
    "Failed"
  );
});
