import assert from "node:assert/strict";
import test from "node:test";
import { DISCONNECTED_WALLETS, loadSource } from "./helpers/test-env.mjs";

const strategyLabMod = await loadSource("src/lib/strategy-lab.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.06 strategy comparison, Uniswap swap framing, honesty checks, and policy gating", () => {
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

  const liveModel = strategyLabMod.buildStrategyLabModel({
    workspace: liveWorkspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
    storedObjectives: [],
  });
  assert.equal(liveModel.plannerAvailable, false);
  assert.equal(liveModel.candidates.length, 0);

  const demoCrossWorkspace = {
    ...liveWorkspace,
    id: "ws_demo_cross",
    name: "Demo Simulation",
    settlementAccountId: "0.0.9001001",
    externalFundingAccountAddress: "0x1111111111111111111111111111111111111111",
    externalFundingEnvironment: "unichain-sepolia",
    mode: "demo",
    policy: {
      ...DEFAULT_FINANCIAL_POLICY,
      allowCrossChainFunding: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
    },
  };

  const demoModel = strategyLabMod.buildStrategyLabModel({
    workspace: demoCrossWorkspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
    storedObjectives: [],
  });
  const mixed = demoModel.candidates.find((c) => c.category === "mixed");
  const local = demoModel.candidates.find((c) => c.category === "hedera_local");
  const cross = demoModel.candidates.find((c) => c.category === "cross_chain");
  assert.ok(mixed && local && cross);
  assert.equal(mixed.selectionStatus, "Selected");
  assert.ok(mixed.costs.estimatedCostMicro > local.costs.estimatedCostMicro);

  const uniswapOps = [...mixed.operations, ...cross.operations].filter(
    (op) =>
      op.label.toLowerCase().includes("uniswap") ||
      op.detail.toLowerCase().includes("uniswap")
  );
  assert.ok(uniswapOps.length >= 2);
  for (const op of uniswapOps) {
    assert.ok(op.detail.toLowerCase().includes("not a bridge"));
  }

  for (const cand of demoModel.candidates) {
    assert.equal(cand.checks.length, 8);
    assert.equal(cand.checks.find((c) => c.id === "c7")?.status, "Unknown");
    assert.equal(cand.checks.find((c) => c.id === "c6")?.status, "Pending");
  }

  const restrictedModel = strategyLabMod.buildStrategyLabModel({
    workspace: {
      ...demoCrossWorkspace,
      policy: { ...demoCrossWorkspace.policy, allowCrossChainFunding: false },
    },
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    selectedObjectiveId: null,
    storedObjectives: [],
  });
  assert.equal(
    restrictedModel.candidates.find((c) => c.category === "mixed")?.feasibility,
    "Blocked"
  );
  assert.equal(
    restrictedModel.candidates.find((c) => c.category === "hedera_local")?.selectionStatus,
    "Selected"
  );
});
