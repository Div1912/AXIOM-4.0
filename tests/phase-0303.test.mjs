import assert from "node:assert/strict";
import test from "node:test";
import { DISCONNECTED_WALLETS, loadSource } from "./helpers/test-env.mjs";

const overview = await loadSource("src/lib/treasury-overview.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.03 BigInt math, failed query non-zero, chain isolation, and demo ranges", () => {
  assert.equal(overview.parseBaseUnits("20000000"), 20_000_000n);
  assert.equal(overview.parseBaseUnits(null), null);
  assert.equal(overview.parseBaseUnits("abc"), null);
  assert.equal(overview.formatMicroUsd(20_500_000n), "$20.50");
  assert.equal(overview.formatMicroUsd(1_000_000_250_000n), "$1,000,000.25");
  assert.equal(overview.formatIntegerTokenUnits(142_050_000_000n, 8, 2), "1,420.50");

  assert.equal(
    overview.computeLiquidityShortfallMicro({
      availableMicro: 20_000_000n,
      reservedMicro: 0n,
      obligationsMicro: 80_000_000n,
    }),
    60_000_000n
  );
  assert.equal(
    overview.computeLiquidityShortfallMicro({
      availableMicro: 100_000_000n,
      reservedMicro: 40_000_000n,
      obligationsMicro: 80_000_000n,
    }),
    20_000_000n
  );
  assert.equal(
    overview.computeLiquidityShortfallMicro({
      availableMicro: null,
      reservedMicro: 0n,
      obligationsMicro: 80_000_000n,
    }),
    null
  );

  const baseWorkspace = {
    id: "ws_test",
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

  const failedModel = overview.buildTreasuryOverviewModel({
    workspace: baseWorkspace,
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
      error: "Mirror timeout",
    },
    unichainInspection: null,
    accountChangeNotice: null,
  });
  assert.equal(failedModel.totalTreasuryUsdMicro, null);
  assert.equal(failedModel.availableSettlementUsdcMicro, null);
  assert.equal(failedModel.projectedShortfallMicro, null);
  assert.ok(failedModel.indicators.some((i) => i.id === "missing-hedera-data"));

  const splitChainModel = overview.buildTreasuryOverviewModel({
    workspace: baseWorkspace,
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: {
      accountId: "0.0.4829100",
      network: "testnet",
      status: "ready",
      existsOnNetwork: true,
      evmAddress: "0x0",
      hbarBalance: "100.00",
      usdcBalance: null,
      hbarTinybars: "10000000000",
      usdcBaseUnits: "0",
      usdcAssociated: false,
      associatedTokenCount: 0,
      otherTokens: [],
      fetchedAt: "2026-12-05T00:05:00.000Z",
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
      fetchedAt: "2026-12-05T00:05:00.000Z",
      error: null,
    },
    accountChangeNotice: null,
  });
  assert.equal(splitChainModel.totalTreasuryUsdMicro, 240_000_000n);
  assert.equal(splitChainModel.availableSettlementUsdcMicro, 0n);
  assert.equal(splitChainModel.allocationsPartial, true);
  assert.ok(splitChainModel.indicators.some((i) => i.id === "concentrated-unichain"));

  const demoModel = overview.buildTreasuryOverviewModel({
    workspace: { ...baseWorkspace, mode: "demo" },
    wallets: DISCONNECTED_WALLETS,
    hederaInspection: null,
    unichainInspection: null,
    accountChangeNotice: null,
  });
  assert.equal(demoModel.isDemo, true);
  assert.equal(demoModel.totalTreasuryUsdMicro, 260_000_000n);
  assert.equal(demoModel.availableSettlementUsdcMicro, 20_000_000n);
  assert.equal(demoModel.upcomingObligationsMicro, 80_000_000n);
  assert.equal(demoModel.projectedShortfallMicro, 60_000_000n);

  for (const range of ["24H", "7D", "30D", "90D"]) {
    const pts = overview.getDemoPortfolioSeries(range, demoModel.totalTreasuryUsdMicro);
    assert.ok(pts.length >= 12);
    assert.equal(pts[pts.length - 1].valueUsd, 260);
  }
});
