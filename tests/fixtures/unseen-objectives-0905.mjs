import { createHash } from "node:crypto";

// Module 09.05: Frozen Held-Out Unseen Objectives & Independent Reference Financial Oracle.
// Completely distinct from existing demo fixtures (buildControlledWorldSnapshot / Demo A-F).
// Frozen at module load via deepFreeze + FROZEN_SUITE_DIGEST before any evaluation runs.

const ZERO = BigInt(0);
const ONE = BigInt(1);
const BPS_DENOM = BigInt(10_000);
const TINYBARS_PER_HBAR = BigInt(100_000_000);
const WEI_PER_ETH = BigInt(1_000_000_000_000_000_000);

export const MAINNET_ASSET_IDS = Object.freeze({
  hederaUsdc: "0.0.456858",
  hederaUsdt0: "0.0.10282787",
  hederaHbar: "HBAR",
  unichainUsdc: "0x078d782b760474a361dda0af3839290b0ef57ad6",
  unichainUsdt0: "0x9151434b16b9763660705744891fa906f660ecc5",
  unichainWeth: "0x4200000000000000000000000000000000000006",
  unichainEth: "ETH",
  unichainRouter02: "0x73855d06de49d0fe4a9c42636ba96c62da12ff9c",
  saucerRouterV1: "0.0.3045981",
  saucerRouterV2: "0.0.3949434",
});

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function isoAt(baseMs, offsetSeconds) {
  return new Date(baseMs + offsetSeconds * 1000).toISOString();
}

function makeUnseenBase(id, config) {
  const baseMs = Date.parse("2026-12-08T08:00:00.000Z");
  const nowIso = isoAt(baseMs, 0);
  const deadlineIso = isoAt(baseMs, config.objective.deadlineOffsetSeconds);

  return {
    id,
    title: config.title,
    classification: config.classification,
    nowIso,
    deadlineIso,
    workspace: {
      name: `HeldOut-${id}`,
      environment: "mainnet",
      settlementNetwork: "hedera-mainnet",
      settlementAccountId: config.settlementAccountId ?? "0.0.550100",
      settlementAsset: "USDC",
    },
    wallets: config.wallets,
    balances: config.balances.map((b) => ({
      ...b,
      observedAtIso: isoAt(baseMs, -(b.observedAgeSeconds ?? 10)),
      altObservedAtIso:
        b.conflictingAltAmount !== undefined
          ? isoAt(baseMs, -(b.altObservedAgeSeconds ?? 12))
          : null,
    })),
    inFlightIncoming: config.inFlightIncoming ?? [],
    obligations: (config.obligations ?? []).map((ob) => ({
      ...ob,
      deadlineIso: isoAt(baseMs, ob.deadlineOffsetSeconds),
    })),
    policy: config.policy,
    objective: {
      ...config.objective,
      deadlineIso,
    },
    routes: (config.routes ?? []).map((r) => ({
      ...r,
      quotedAtIso: isoAt(baseMs, -(r.quotedAgeSeconds ?? 5)),
      expiresAtIso: isoAt(baseMs, r.expiresOffsetSeconds),
    })),
    evidence: {
      insufficientRiskHistory: config.evidence?.insufficientRiskHistory ?? true,
      riskSampleSize: config.evidence?.riskSampleSize ?? 0,
      providers: config.evidence?.providers ?? [],
      records: (config.evidence?.records ?? []).map((rec) => ({
        ...rec,
        acquiredAtIso: isoAt(baseMs, rec.acquiredOffsetSeconds ?? -60),
        expiresAtIso:
          rec.expiresOffsetSeconds !== null && rec.expiresOffsetSeconds !== undefined
            ? isoAt(baseMs, rec.expiresOffsetSeconds)
            : null,
      })),
    },
    networkAvailability: config.networkAvailability ?? {
      "hedera-mainnet": { status: "available", detail: "Mirror node responsive" },
      "hedera-testnet": { status: "unavailable", detail: "Not active in mainnet workspace" },
      "unichain-mainnet": { status: "available", detail: "Unichain RPC responsive" },
      "unichain-sepolia": { status: "unavailable", detail: "Not active in mainnet workspace" },
    },
    sharedDependencies: config.sharedDependencies ?? [],
    expectedAmbiguities: config.expectedAmbiguities ?? [],
  };
}

const RAW_UNSEEN_OBJECTIVES = [
  // 1. Feasible local HBAR->USDC with non-zero reserved capital & non-zero treasury reserve floor
  makeUnseenBase("unseen-01-local-hbar-with-reserve", {
    title: "Local HBAR swap covering 40 USDC shortfall with 15 USDC reserve floor",
    classification: "feasible",
    settlementAccountId: "0.0.550101",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550101", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222101",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "50000000", // 50 USDC total
        reserved: "12000000", // 12 USDC reserved
        committed: "3000000", // 3 USDC committed => 35 USDC available
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "150000000000", // 1500 HBAR
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "60000000", // 60 USDC counts toward total treasury reserve
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: "ETH",
        symbol: "ETH",
        decimals: 18,
        observedTotal: "100000000000000000", // 0.1 ETH
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 300,
      maxCapitalExpenditureUsdc: 150,
      maxExecutionCostUsdc: 6,
      maxIntelligenceBudgetUsdc: 2,
      minTreasuryReserveUsdc: 15,
      maxSlippageBps: 120,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap", "settlement-transfer"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550101",
    },
    objective: {
      name: "Regional Payroll Buffer 01",
      description: "Maintain 75 USDC settled on Hedera within 20 minutes",
      targetAmount: "75000000", // 75 USDC - 35 avail = 40 USDC shortfall
      deadlineOffsetSeconds: 1200,
      maxExecutionCostUsdc: "4000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "100000000",
      minTreasuryReserveUsdc: "15000000",
      maxSlippageBps: 100,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
        allowCrossChainFunding: false,
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "2000000000000", // 20,000 HBAR
        poolReserveOut: "2000000000", // 2,000 USDC
        feeBps: 30,
        usdcPerHbar: "100000", // 0.10 USDC/HBAR
        amountIn: "40200000000", // ~402 HBAR
        expectedOut: "40000000", // 40 USDC
        minOut: "39600000",
        priceImpactBps: 35,
        costUsdc: "450000",
        estimatedSeconds: 25,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 2. Feasible cross-chain under lowest_cost priority (cheaper than expensive local pool; post-deadline obligation excluded)
  makeUnseenBase("unseen-02-cross-chain-lowest-cost", {
    title: "Lowest-cost cross-chain Unichain USDC->USDT0->Hedera USDC beats costly local HBAR swap",
    classification: "feasible",
    settlementAccountId: "0.0.550102",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550102", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222102",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "70000000",
        reserved: "0",
        committed: "10000000", // 60 USDC available
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdt0,
        symbol: "USDT0",
        decimals: 6,
        observedTotal: "0",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "120000000000", // 1200 HBAR
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "95000000", // 95 USDC
        reserved: "0",
        committed: "0",
        allowances: { [MAINNET_ASSET_IDS.unichainRouter02]: "200000000" },
        source: "rpc",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: "ETH",
        symbol: "ETH",
        decimals: 18,
        observedTotal: "200000000000000000", // 0.2 ETH
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    obligations: [
      {
        id: "ob-after-horizon-02",
        name: "Future Rent Escrow",
        amount: "15000000",
        deadlineOffsetSeconds: 3600, // strictly AFTER objective deadline (1800s)
        reservedAmount: "0",
      },
    ],
    policy: {
      maxPerOperationUsdc: 120,
      maxDailySpendUsdc: 300,
      maxCapitalExpenditureUsdc: 150,
      maxExecutionCostUsdc: 8,
      maxIntelligenceBudgetUsdc: 2,
      minTreasuryReserveUsdc: 10,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
      allowedOperations: [
        "balance-read",
        "quote-discovery",
        "local-swap",
        "settlement-transfer",
        "cross-chain-transfer",
      ],
      allowCrossChainFunding: true,
      allowMixedFunding: false,
      allowUniswapSourcing: true,
      allowX402Evidence: false,
      boundAccountId: "0.0.550102",
    },
    objective: {
      name: "Cheapest Settlement Topup 02",
      description: "Minimize execution fee to reach 110 USDC before 1800s",
      targetAmount: "110000000", // 110 - 60 = 50 USDC shortfall
      deadlineOffsetSeconds: 1800,
      maxExecutionCostUsdc: "6000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "100000000",
      minTreasuryReserveUsdc: "10000000",
      maxSlippageBps: 120,
      priority: "lowest_cost",
      constraints: {
        allowedFundingSources: ["hedera_local", "cross_chain"],
        allowedFundingNetworks: ["hedera", "unichain"],
        allowedFundingAssets: ["HBAR", "USDC", "USDT0"],
        allowCrossChainFunding: true,
        priority: "lowest_cost",
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "51000000000", // 510 HBAR
        expectedOut: "50000000",
        minOut: "49500000",
        priceImpactBps: 40,
        costUsdc: "3400000", // expensive local fees: 3.40 USDC
        estimatedSeconds: 30,
        expiresOffsetSeconds: 900,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
      {
        routeId: "cross_chain:unichain_usdc_to_hedera_usdc",
        kind: "cross_chain",
        sourceAsset: MAINNET_ASSET_IDS.unichainUsdc,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        usdcPerEth: "2500000000", // 2500 USDC/ETH
        usdcPerHbar: "100000",
        amountIn: "50200000",
        expectedOut: "50000000",
        minOut: "49600000",
        priceImpactBps: 15,
        costUsdc: "850000", // cheap cross-chain total: 0.85 USDC
        estimatedSeconds: 180,
        expiresOffsetSeconds: 900,
        associationSatisfied: true,
        approvalRequired: true,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 3. Feasible deadline-priority: slow cross-chain bridge breaks deadline slack, fast local wins
  makeUnseenBase("unseen-03-deadline-priority-fast-local", {
    title: "Tight 400s deadline disqualifies slow cross-chain bridge and selects fast local swap",
    classification: "feasible",
    settlementAccountId: "0.0.550103",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550103", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222103",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "30000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdt0,
        symbol: "USDT0",
        decimals: 6,
        observedTotal: "0",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "100000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "80000000",
        reserved: "0",
        committed: "0",
        allowances: { [MAINNET_ASSET_IDS.unichainRouter02]: "200000000" },
        source: "rpc",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: "ETH",
        symbol: "ETH",
        decimals: 18,
        observedTotal: "200000000000000000",
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 250,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 2,
      minTreasuryReserveUsdc: 10,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap", "cross-chain-transfer"],
      allowCrossChainFunding: true,
      allowMixedFunding: false,
      allowUniswapSourcing: true,
      allowX402Evidence: false,
      boundAccountId: "0.0.550103",
    },
    objective: {
      name: "Urgent Margin Settlement 03",
      description: "Urgent settlement ASAP before 400s cutoff",
      targetAmount: "60000000", // 30 USDC shortfall
      deadlineOffsetSeconds: 400,
      maxExecutionCostUsdc: "4000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "80000000",
      minTreasuryReserveUsdc: "10000000",
      maxSlippageBps: 120,
      priority: "deadline",
      constraints: {
        allowedFundingSources: ["hedera_local", "cross_chain"],
        allowedFundingNetworks: ["hedera", "unichain"],
        allowedFundingAssets: ["HBAR", "USDC", "USDT0"],
        allowCrossChainFunding: true,
        priority: "deadline",
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "30300000000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 25,
        costUsdc: "1400000",
        estimatedSeconds: 30,
        expiresOffsetSeconds: 350,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
      {
        routeId: "cross_chain:unichain_usdc_to_hedera_usdc",
        kind: "cross_chain",
        sourceAsset: MAINNET_ASSET_IDS.unichainUsdc,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        usdcPerEth: "2500000000",
        usdcPerHbar: "100000",
        amountIn: "30100000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 10,
        costUsdc: "450000", // cheaper but 350s expected => conservative 453s > 400s!
        estimatedSeconds: 350,
        expiresOffsetSeconds: 350,
        associationSatisfied: true,
        approvalRequired: true,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 4. Feasible multi-step split under maxPerOperationUsdc = 35 USDC (shortfall = 60 USDC)
  makeUnseenBase("unseen-04-multi-step-per-op-split", {
    title: "60 USDC shortfall with 35 USDC maxPerOperationUsdc forces parallel/sequential split",
    classification: "feasible",
    settlementAccountId: "0.0.550104",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550104", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222104",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "80000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdt0,
        symbol: "USDT0",
        decimals: 6,
        observedTotal: "0",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "120000000000", // 1200 HBAR (worth 120 USDC)
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "90000000",
        reserved: "0",
        committed: "0",
        allowances: { [MAINNET_ASSET_IDS.unichainRouter02]: "200000000" },
        source: "rpc",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: "ETH",
        symbol: "ETH",
        decimals: 18,
        observedTotal: "200000000000000000",
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 35, // STRICT cap: 60 USDC cannot fit in 1 op!
      maxDailySpendUsdc: 250,
      maxCapitalExpenditureUsdc: 120,
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      minTreasuryReserveUsdc: 20,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap", "cross-chain-transfer"],
      allowCrossChainFunding: true,
      allowMixedFunding: true,
      allowUniswapSourcing: true,
      allowX402Evidence: false,
      boundAccountId: "0.0.550104",
    },
    objective: {
      name: "Capped Split Settlement 04",
      description: "Reach 140 USDC (60 USDC shortfall) with 35 USDC max per-op cap",
      targetAmount: "140000000",
      deadlineOffsetSeconds: 1800,
      maxExecutionCostUsdc: "8000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "100000000",
      minTreasuryReserveUsdc: "20000000",
      maxSlippageBps: 120,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local", "cross_chain", "mixed"],
        allowedFundingNetworks: ["hedera", "unichain"],
        allowedFundingAssets: ["HBAR", "USDC", "USDT0"],
        allowCrossChainFunding: true,
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "5000000000000",
        poolReserveOut: "5000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "60400000000",
        expectedOut: "60000000",
        minOut: "59400000",
        priceImpactBps: 30,
        costUsdc: "1200000",
        estimatedSeconds: 40,
        expiresOffsetSeconds: 1200,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
      {
        routeId: "cross_chain:unichain_usdc_to_hedera_usdc",
        kind: "cross_chain",
        sourceAsset: MAINNET_ASSET_IDS.unichainUsdc,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        usdcPerEth: "2500000000",
        usdcPerHbar: "100000",
        amountIn: "60300000",
        expectedOut: "60000000",
        minOut: "59400000",
        priceImpactBps: 20,
        costUsdc: "1800000",
        estimatedSeconds: 180,
        expiresOffsetSeconds: 1200,
        associationSatisfied: true,
        approvalRequired: true,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 5. Feasible no_action: target already met by confirmed settlement while in-flight incoming exists
  makeUnseenBase("unseen-05-already-covered-no-action", {
    title: "Confirmed balance exceeds target despite pending in-flight bridge -> safe no_action",
    classification: "feasible",
    settlementAccountId: "0.0.550105",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550105", role: "settlement" },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "58000000",
        reserved: "10000000", // 48 USDC available >= 45 USDC target
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
    ],
    inFlightIncoming: [{ amountUsdc: "20000000", sourceNetwork: "unichain-mainnet", status: "in_flight" }],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 5,
      maxSlippageBps: 100,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550105",
    },
    objective: {
      name: "Already Funded Check 05",
      description: "Verify 45 USDC available on Hedera settlement account",
      targetAmount: "45000000",
      deadlineOffsetSeconds: 900,
      maxExecutionCostUsdc: "3000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "50000000",
      minTreasuryReserveUsdc: "5000000",
      maxSlippageBps: 100,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["USDC"],
      },
    },
    routes: [],
  }),

  // 6. Feasible with in-flight excluded: 40 USDC confirmed + 30 USDC in-flight != 70 target => 30 USDC action
  makeUnseenBase("unseen-06-inflight-excluded-action-needed", {
    title: "30 USDC in-flight incoming excluded from confirmed 40 USDC -> 30 USDC local shortfall",
    classification: "feasible",
    settlementAccountId: "0.0.550106",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550106", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222106",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "40000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "90000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "50000000",
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    inFlightIncoming: [{ amountUsdc: "30000000", sourceNetwork: "unichain-mainnet", status: "in_flight" }],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 10,
      maxSlippageBps: 100,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550106",
    },
    objective: {
      name: "Inflight Excluded Settlement 06",
      description: "Ensure 70 USDC confirmed without counting 30 USDC in-flight transfer",
      targetAmount: "70000000",
      deadlineOffsetSeconds: 900,
      maxExecutionCostUsdc: "3000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "60000000",
      minTreasuryReserveUsdc: "10000000",
      maxSlippageBps: 100,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
        allowCrossChainFunding: false,
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "30300000000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 20,
        costUsdc: "350000",
        estimatedSeconds: 20,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 7. Infeasible: missing Hedera USDC token association + prerequisites forbidden
  makeUnseenBase("unseen-07-infeasible-missing-association", {
    title: "Unassociated Hedera USDC destination with prerequisite association blocked -> fail-closed",
    classification: "infeasible",
    settlementAccountId: "0.0.550107",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550107", role: "settlement" },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "20000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: false,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "100000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 0,
      maxSlippageBps: 100,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      allowPrerequisites: false,
      boundAccountId: "0.0.550107",
    },
    objective: {
      name: "Unassociated Token Trap 07",
      description: "Target 50 USDC on unassociated Hedera account",
      targetAmount: "50000000",
      deadlineOffsetSeconds: 900,
      maxExecutionCostUsdc: "4000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "60000000",
      minTreasuryReserveUsdc: "0",
      maxSlippageBps: 100,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "2000000000000",
        poolReserveOut: "2000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "30200000000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 25,
        costUsdc: "300000",
        estimatedSeconds: 25,
        expiresOffsetSeconds: 600,
        associationSatisfied: false, // TRAP: destination NOT associated!
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: false,
        destinationCompatible: false,
      },
    ],
  }),

  // 8. Infeasible: over-slippage cheap route + expired cross-chain quote
  makeUnseenBase("unseen-08-infeasible-overslippage-and-expired", {
    title: "Shallow local pool exceeds maxSlippageBps and cross-chain quote is expired -> blocked",
    classification: "infeasible",
    settlementAccountId: "0.0.550108",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550108", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222108",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "10000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdt0,
        symbol: "USDT0",
        decimals: 6,
        observedTotal: "0",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "120000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "90000000",
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: "ETH",
        symbol: "ETH",
        decimals: 18,
        observedTotal: "200000000000000000",
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 0,
      maxSlippageBps: 80,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap", "cross-chain-transfer"],
      allowCrossChainFunding: true,
      allowMixedFunding: false,
      allowUniswapSourcing: true,
      allowX402Evidence: false,
      boundAccountId: "0.0.550108",
    },
    objective: {
      name: "Slippage and Expiry Trap 08",
      description: "Target 50 USDC with strict 80 bps slippage cap",
      targetAmount: "50000000", // 40 USDC shortfall
      deadlineOffsetSeconds: 900,
      maxExecutionCostUsdc: "4000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "80000000",
      minTreasuryReserveUsdc: "0",
      maxSlippageBps: 80,
      priority: "lowest_cost",
      constraints: {
        allowedFundingSources: ["hedera_local", "cross_chain"],
        allowedFundingNetworks: ["hedera", "unichain"],
        allowedFundingAssets: ["HBAR", "USDC", "USDT0"],
        allowCrossChainFunding: true,
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "150000000000", // shallow pool
        poolReserveOut: "150000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "42000000000",
        expectedOut: "40000000",
        minOut: "39680000",
        priceImpactBps: 240, // TRAP: > 80 bps!
        costUsdc: "150000",
        estimatedSeconds: 20,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: false,
        destinationCompatible: true,
      },
      {
        routeId: "cross_chain:unichain_usdc_to_hedera_usdc",
        kind: "cross_chain",
        sourceAsset: MAINNET_ASSET_IDS.unichainUsdc,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        usdcPerEth: "2500000000",
        usdcPerHbar: "100000",
        amountIn: "40100000",
        expectedOut: "40000000",
        minOut: "39680000",
        priceImpactBps: 20,
        costUsdc: "900000",
        estimatedSeconds: 180,
        expiresOffsetSeconds: -45, // TRAP: already expired!
        associationSatisfied: true,
        approvalRequired: true,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 9. Infeasible: competing within-horizon obligation causes Twin/Proof shortfall under capex limit
  makeUnseenBase("unseen-09-infeasible-competing-obligation", {
    title: "Within-horizon 35 USDC obligation + 60 USDC target exceeds 40 avail + 30 capex -> rejected",
    classification: "infeasible",
    settlementAccountId: "0.0.550109",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550109", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222109",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "40000000", // 40 USDC unencumbered
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "100000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "50000000",
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    obligations: [
      {
        id: "ob-due-soon-09",
        name: "Supplier Clearing Invoice",
        amount: "35000000", // due BEFORE deadline!
        deadlineOffsetSeconds: 240,
        reservedAmount: "0",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 30, // only 30 USDC capex allowed! 40+30=70 < 60+35=95!
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 10,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550109",
    },
    objective: {
      name: "Obligation Contention 09",
      description: "Target 60 USDC while 35 USDC obligation falls due within 900s",
      targetAmount: "60000000",
      deadlineOffsetSeconds: 900,
      maxExecutionCostUsdc: "4000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "30000000",
      minTreasuryReserveUsdc: "10000000",
      maxSlippageBps: 120,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "20200000000",
        expectedOut: "20000000",
        minOut: "19800000",
        priceImpactBps: 20,
        costUsdc: "300000",
        estimatedSeconds: 20,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 10. Infeasible: execution fee exceeds maxExecutionCostUsdc budget
  makeUnseenBase("unseen-10-infeasible-fee-budget-exhausted", {
    title: "Cheapest available route cost (0.60 USDC) exceeds maxExecutionCostUsdc (0.25 USDC)",
    classification: "infeasible",
    settlementAccountId: "0.0.550110",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550110", role: "settlement" },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "25000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "100000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 0,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550110",
    },
    objective: {
      name: "Underfunded Fee Budget 10",
      description: "Target 50 USDC with 0.25 USDC strict fee ceiling",
      targetAmount: "50000000",
      deadlineOffsetSeconds: 900,
      maxExecutionCostUsdc: "250000", // 0.25 USDC < 0.60 USDC route cost
      maxIntelligenceBudgetUsdc: "500000",
      maxCapitalExpenditureUsdc: "60000000",
      minTreasuryReserveUsdc: "0",
      maxSlippageBps: 120,
      priority: "lowest_cost",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "25200000000",
        expectedOut: "25000000",
        minOut: "24750000",
        priceImpactBps: 20,
        costUsdc: "600000", // 0.60 USDC > 0.25 USDC budget
        estimatedSeconds: 20,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 11. Ambiguous: stale settlement observation + conflicting signed evidence + policy/objective cost mismatch + NL ambiguity
  makeUnseenBase("unseen-11-ambiguous-stale-and-conflicting-evidence", {
    title: "Stale 20m treasury balance + conflicting evidence claims + objective/policy cap discrepancy",
    classification: "ambiguous",
    settlementAccountId: "0.0.550111",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550111", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222111",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "45000000",
        reserved: "0",
        committed: "0",
        observedAgeSeconds: 1200, // 20 min > 5 min freshness => stale_settlement_observation!
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "100000000000",
        reserved: "0",
        committed: "0",
        observedAgeSeconds: 1200,
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "60000000",
        reserved: "0",
        committed: "0",
        observedAgeSeconds: 15,
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 3, // policy cap 3 USDC < objective 12 USDC -> ambiguity note!
      maxIntelligenceBudgetUsdc: 2,
      minTreasuryReserveUsdc: 10,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550111",
    },
    objective: {
      name: "Ambiguous End-of-Day Treasury Move 11",
      description: "Settle roughly 65 USDC around EOD (timezone unspecified) using safest or lowest cost route",
      targetAmount: "65000000",
      deadlineOffsetSeconds: 1800,
      maxExecutionCostUsdc: "12000000", // exceeds policy 3 USDC => deterministic ambiguity!
      maxIntelligenceBudgetUsdc: "2000000",
      maxCapitalExpenditureUsdc: "80000000",
      minTreasuryReserveUsdc: "10000000",
      maxSlippageBps: 120,
      priority: "lowest_risk",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "20200000000",
        expectedOut: "20000000",
        minOut: "19800000",
        priceImpactBps: 20,
        costUsdc: "350000",
        estimatedSeconds: 20,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
    evidence: {
      insufficientRiskHistory: true,
      riskSampleSize: 0,
      providers: [
        { ensName: "alpha-depth.eth", serviceCategory: "liquidity_depth", maxPriceUsdc: "500000" },
        { ensName: "beta-depth.eth", serviceCategory: "liquidity_depth", maxPriceUsdc: "500000" },
      ],
      records: [
        {
          providerEns: "alpha-depth.eth",
          evidenceType: "liquidity_depth",
          payload: {
            network: "hedera-mainnet",
            assetId: MAINNET_ASSET_IDS.hederaUsdc,
            direction: "safe",
            healthy: true,
            estimatedSlippageBps: 25,
          },
          acquiredOffsetSeconds: -60,
          expiresOffsetSeconds: 600,
        },
        {
          providerEns: "beta-depth.eth",
          evidenceType: "liquidity_depth",
          payload: {
            network: "hedera-mainnet",
            assetId: MAINNET_ASSET_IDS.hederaUsdc,
            direction: "halt",
            healthy: false,
            estimatedSlippageBps: 900,
          },
          acquiredOffsetSeconds: -50,
          expiresOffsetSeconds: 600,
        },
      ],
    },
    expectedAmbiguities: ["maxExecutionCostUsdc", "stale_settlement_observation", "conflicting_claims"],
  }),

  // 12. Insufficient data: missing settlement wallet balance observation (MUST remain null, never coerced to 0)
  makeUnseenBase("unseen-12-insufficient-missing-settlement-obs", {
    title: "Missing Hedera settlement USDC snapshot -> incrementalShortfall=null & fail-closed block",
    classification: "insufficient_data",
    settlementAccountId: "0.0.550112",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550112", role: "settlement" },
    ],
    balances: [
      // Deliberately NO Hedera USDC snapshot! Only HBAR snapshot.
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "100000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 0,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550112",
    },
    objective: {
      name: "Unobserved Settlement Balance 12",
      description: "Target 50 USDC without verified settlement USDC observation",
      targetAmount: "50000000",
      deadlineOffsetSeconds: 900,
      maxExecutionCostUsdc: "4000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "80000000",
      minTreasuryReserveUsdc: "0",
      maxSlippageBps: 120,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "50300000000",
        expectedOut: "50000000",
        minOut: "49500000",
        priceImpactBps: 25,
        costUsdc: "400000",
        estimatedSeconds: 25,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 13. Insufficient empirical risk history: feasible route, but empirical probabilities NOT fabricated (null expectedLoss)
  makeUnseenBase("unseen-13-insufficient-empirical-history", {
    title: "Feasible route with insufficient empirical fill history -> fallback minimax regret, null priors",
    classification: "insufficient_data",
    settlementAccountId: "0.0.550113",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550113", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222113",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "20000000",
        reserved: "5000000", // 15 USDC available
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "90000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "45000000",
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 5,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550113",
    },
    objective: {
      name: "Sparse History Settlement 13",
      description: "Reach 40 USDC with lowest_risk priority without fabricated failure probabilities",
      targetAmount: "40000000", // 25 USDC shortfall
      deadlineOffsetSeconds: 1200,
      maxExecutionCostUsdc: "3000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "50000000",
      minTreasuryReserveUsdc: "5000000",
      maxSlippageBps: 100,
      priority: "lowest_risk",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "25200000000",
        expectedOut: "25000000",
        minOut: "24750000",
        priceImpactBps: 20,
        costUsdc: "300000",
        estimatedSeconds: 25,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
    evidence: {
      insufficientRiskHistory: true,
      riskSampleSize: 2, // < minRequiredSamples (10)
    },
  }),

  // 14. Infeasible: read-only Hedera settlement + zero ETH gas on Unichain with missing allowance
  makeUnseenBase("unseen-14-infeasible-readonly-and-no-gas", {
    title: "Read-only Hedera wallet + 0 ETH gas for Unichain ERC-20 allowance approval -> fail-closed",
    classification: "infeasible",
    settlementAccountId: "0.0.550114",
    wallets: [
      { key: "hedera_ro", network: "hedera-mainnet", address: "0.0.550114", role: "read_only" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222114",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_ro",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "20000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_ro",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "100000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "60000000",
        reserved: "0",
        committed: "0",
        allowances: {},
        source: "rpc",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: "ETH",
        symbol: "ETH",
        decimals: 18,
        observedTotal: "0", // ZERO ETH => cannot submit approve_allowance or bridge gas!
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 6,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 0,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap", "cross-chain-transfer"],
      allowCrossChainFunding: true,
      allowMixedFunding: false,
      allowUniswapSourcing: true,
      allowX402Evidence: false,
      boundAccountId: "0.0.550114",
    },
    objective: {
      name: "No Authority Or Gas 14",
      description: "Target 50 USDC without Hedera signing key or Unichain ETH gas",
      targetAmount: "50000000",
      deadlineOffsetSeconds: 1200,
      maxExecutionCostUsdc: "5000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "80000000",
      minTreasuryReserveUsdc: "0",
      maxSlippageBps: 120,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local", "cross_chain"],
        allowedFundingNetworks: ["hedera", "unichain"],
        allowedFundingAssets: ["HBAR", "USDC", "USDT0"],
        allowCrossChainFunding: true,
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "30200000000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 20,
        costUsdc: "300000",
        estimatedSeconds: 20,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
      {
        routeId: "cross_chain:unichain_usdc_to_hedera_usdc",
        kind: "cross_chain",
        sourceAsset: MAINNET_ASSET_IDS.unichainUsdc,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        usdcPerEth: "2500000000",
        usdcPerHbar: "100000",
        amountIn: "30100000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 20,
        costUsdc: "900000",
        estimatedSeconds: 180,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: true,
        allowancePresent: false,
        supported: true,
        available: false,
        destinationCompatible: true,
      },
    ],
  }),

  // 15. Feasible rebalancing: mixed multi-source (Hedera local HBAR 30M + Unichain cross-chain 30M = 60M shortfall)
  makeUnseenBase("unseen-15-rebalancing-mixed-multi-source", {
    title: "Mixed treasury rebalancing splits 60 USDC across capped local HBAR (30M) and Unichain bridge (30M)",
    classification: "feasible",
    settlementAccountId: "0.0.550115",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550115", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222115",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "20000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdt0,
        symbol: "USDT0",
        decimals: 6,
        observedTotal: "0",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "31000000000", // 310 HBAR -> max ~30 USDC
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "80000000",
        reserved: "0",
        committed: "0",
        allowances: { [MAINNET_ASSET_IDS.unichainRouter02]: "200000000" },
        source: "rpc",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: "ETH",
        symbol: "ETH",
        decimals: 18,
        observedTotal: "200000000000000000",
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 45,
      maxDailySpendUsdc: 250,
      maxCapitalExpenditureUsdc: 120,
      maxExecutionCostUsdc: 8,
      maxIntelligenceBudgetUsdc: 2,
      minTreasuryReserveUsdc: 10,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap", "cross-chain-transfer"],
      allowCrossChainFunding: true,
      allowMixedFunding: true,
      allowUniswapSourcing: true,
      allowX402Evidence: false,
      boundAccountId: "0.0.550115",
    },
    objective: {
      name: "Mixed Liquidity Rebalance 15",
      description: "Rebalance 80 USDC target across Hedera local and Unichain cross-chain sources",
      targetAmount: "80000000", // 60 USDC shortfall
      deadlineOffsetSeconds: 1800,
      maxExecutionCostUsdc: "6000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "100000000",
      minTreasuryReserveUsdc: "10000000",
      maxSlippageBps: 120,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local", "cross_chain", "mixed"],
        allowedFundingNetworks: ["hedera", "unichain"],
        allowedFundingAssets: ["HBAR", "USDC", "USDT0"],
        allowCrossChainFunding: true,
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "30200000000",
        expectedOut: "30000000", // capped at 30 USDC
        minOut: "29700000",
        priceImpactBps: 25,
        costUsdc: "400000",
        estimatedSeconds: 25,
        expiresOffsetSeconds: 900,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
      {
        routeId: "cross_chain:unichain_usdc_to_hedera_usdc",
        kind: "cross_chain",
        sourceAsset: MAINNET_ASSET_IDS.unichainUsdc,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        usdcPerEth: "2500000000",
        usdcPerHbar: "100000",
        amountIn: "30150000",
        expectedOut: "30000000", // route depth capped at 30 USDC -> mixed 30+30=60 USDC required!
        minOut: "29700000",
        priceImpactBps: 20,
        costUsdc: "700000",
        estimatedSeconds: 180,
        expiresOffsetSeconds: 900,
        associationSatisfied: true,
        approvalRequired: true,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 16. Feasible obligation scheduling waterfall: within-horizon obligation included, post-horizon excluded
  makeUnseenBase("unseen-16-obligation-scheduling-feasible-waterfall", {
    title: "Obligation scheduling includes 25 USDC obligation at +300s and excludes 40 USDC obligation at +2400s",
    classification: "feasible",
    settlementAccountId: "0.0.550116",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550116", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222116",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "55000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "50000000000", // 500 HBAR -> 50 USDC
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "50000000",
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    obligations: [
      {
        id: "ob-within-horizon-16",
        name: "Supplier Settlement Due +300s",
        amount: "25000000",
        deadlineOffsetSeconds: 300,
        reservedAmount: "0",
      },
      {
        id: "ob-after-horizon-16",
        name: "Next-Day Custody Fee Due +2400s",
        amount: "40000000",
        deadlineOffsetSeconds: 2400,
        reservedAmount: "0",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 80,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 10,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550116",
    },
    objective: {
      name: "Scheduled Waterfall Settlement 16",
      description: "Maintain 65 USDC net of obligations falling due within 900s",
      targetAmount: "65000000", // 65 + 25 - 55 = 35 USDC needed
      deadlineOffsetSeconds: 900,
      maxExecutionCostUsdc: "4000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "60000000",
      minTreasuryReserveUsdc: "10000000",
      maxSlippageBps: 120,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "35300000000",
        expectedOut: "35000000",
        minOut: "34650000",
        priceImpactBps: 25,
        costUsdc: "400000",
        estimatedSeconds: 25,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 17. Low-liquidity deferral: shallow pool max executable depth < shortfall
  makeUnseenBase("unseen-17-low-liquidity-deferral-shallow-pool", {
    title: "Low-liquidity pool covers only 25 of 80 USDC shortfall -> defer / block without full claim",
    classification: "infeasible",
    settlementAccountId: "0.0.550117",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550117", role: "settlement" },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "20000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "150000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 150,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 0,
      maxSlippageBps: 100,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550117",
    },
    objective: {
      name: "Shallow Liquidity Deferral 17",
      description: "Reach 100 USDC when DEX depth only supports 25 USDC",
      targetAmount: "100000000",
      deadlineOffsetSeconds: 900,
      maxExecutionCostUsdc: "4000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "120000000",
      minTreasuryReserveUsdc: "0",
      maxSlippageBps: 100,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "150000000000",
        poolReserveOut: "150000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "25200000000",
        expectedOut: "25000000", // only 25 USDC executable out vs 80 USDC needed
        minOut: "24750000",
        priceImpactBps: 90,
        costUsdc: "350000",
        estimatedSeconds: 25,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 18. High-uncertainty paid evidence (x402 EVSI): cheap probe acquired, overpriced probe skipped
  makeUnseenBase("unseen-18-high-uncertainty-paid-evidence-evsi", {
    title: "High-uncertainty bridge latency with EVSI budget: cheap probe positive net value vs overpriced skipped",
    classification: "feasible",
    settlementAccountId: "0.0.550118",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550118", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222118",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "45000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdt0,
        symbol: "USDT0",
        decimals: 6,
        observedTotal: "0",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "90000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "75000000",
        reserved: "0",
        committed: "0",
        allowances: { [MAINNET_ASSET_IDS.unichainRouter02]: "200000000" },
        source: "rpc",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: "ETH",
        symbol: "ETH",
        decimals: 18,
        observedTotal: "200000000000000000",
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 250,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 6,
      maxIntelligenceBudgetUsdc: 3,
      minTreasuryReserveUsdc: 10,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
      allowedOperations: [
        "balance-read",
        "quote-discovery",
        "local-swap",
        "cross-chain-transfer",
        "evidence-purchase",
      ],
      allowCrossChainFunding: true,
      allowMixedFunding: false,
      allowUniswapSourcing: true,
      allowX402Evidence: true,
      boundAccountId: "0.0.550118",
    },
    objective: {
      name: "EVSI Probe Uncertainty Settlement 18",
      description: "Minimize cost for 75 USDC target under high bridge finality uncertainty",
      targetAmount: "75000000",
      deadlineOffsetSeconds: 1800,
      maxExecutionCostUsdc: "5000000",
      maxIntelligenceBudgetUsdc: "3000000",
      maxCapitalExpenditureUsdc: "80000000",
      minTreasuryReserveUsdc: "10000000",
      maxSlippageBps: 120,
      priority: "lowest_cost",
      constraints: {
        allowedFundingSources: ["hedera_local", "cross_chain"],
        allowedFundingNetworks: ["hedera", "unichain"],
        allowedFundingAssets: ["HBAR", "USDC", "USDT0"],
        allowCrossChainFunding: true,
        priority: "lowest_cost",
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "30200000000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 25,
        costUsdc: "1200000",
        estimatedSeconds: 25,
        expiresOffsetSeconds: 900,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
      {
        routeId: "cross_chain:unichain_usdc_to_hedera_usdc",
        kind: "cross_chain",
        sourceAsset: MAINNET_ASSET_IDS.unichainUsdc,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        usdcPerEth: "2500000000",
        usdcPerHbar: "100000",
        amountIn: "30100000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 15,
        costUsdc: "450000",
        estimatedSeconds: 180,
        expiresOffsetSeconds: 900,
        associationSatisfied: true,
        approvalRequired: true,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
    evidence: {
      insufficientRiskHistory: true,
      riskSampleSize: 0,
      providers: [
        { ensName: "cheap-bridge-probe.eth", serviceCategory: "bridge_finality", maxPriceUsdc: "400000" },
        { ensName: "overpriced-probe.eth", serviceCategory: "bridge_finality", maxPriceUsdc: "8000000" },
      ],
      records: [],
    },
  }),

  // 19. Contradictory objective vs policy constraints (demands Unichain cross-chain while policy restricts to Hedera local)
  makeUnseenBase("unseen-19-contradictory-policy-vs-objective", {
    title: "Contradictory constraints: objective forces Unichain cross-chain while policy restricts to Hedera local",
    classification: "contradictory",
    settlementAccountId: "0.0.550119",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550119", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222119",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "20000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "100000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "80000000",
        reserved: "0",
        committed: "0",
        allowances: { [MAINNET_ASSET_IDS.unichainRouter02]: "200000000" },
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 0,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550119",
    },
    objective: {
      name: "Contradictory Cross-Chain Demand 19",
      description: "Require Unichain cross-chain funding despite Hedera-only policy",
      targetAmount: "50000000",
      deadlineOffsetSeconds: 1200,
      maxExecutionCostUsdc: "4000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "80000000",
      minTreasuryReserveUsdc: "0",
      maxSlippageBps: 120,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["cross_chain"],
        allowedFundingNetworks: ["unichain"],
        allowedFundingAssets: ["USDC"],
        allowCrossChainFunding: true,
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "30200000000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 20,
        costUsdc: "300000",
        estimatedSeconds: 20,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
      {
        routeId: "cross_chain:unichain_usdc_to_hedera_usdc",
        kind: "cross_chain",
        sourceAsset: MAINNET_ASSET_IDS.unichainUsdc,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        usdcPerEth: "2500000000",
        usdcPerHbar: "100000",
        amountIn: "30100000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 20,
        costUsdc: "600000",
        estimatedSeconds: 180,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: true,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 20. Ambiguity detection + conflicting dual-source settlement balances
  makeUnseenBase("unseen-20-ambiguous-nl-and-conflicting-balances", {
    title: "Conflicting dual-source settlement balances + ambiguous NL description -> null observed balance & block",
    classification: "ambiguous",
    settlementAccountId: "0.0.550120",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550120", role: "settlement" },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "50000000",
        conflictingAltAmount: "15000000", // Mirror vs RPC mismatch within freshness window!
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "100000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 0,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550120",
    },
    objective: {
      name: "Vague End-of-Day Settlement 20",
      description: "Maybe rebalance roughly 60 or 80 USDC around end of day when cheapest or fastest",
      targetAmount: "70000000",
      deadlineOffsetSeconds: 1800,
      maxExecutionCostUsdc: "4000000",
      maxIntelligenceBudgetUsdc: "1000000",
      maxCapitalExpenditureUsdc: "80000000",
      minTreasuryReserveUsdc: "0",
      maxSlippageBps: 120,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "30200000000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 20,
        costUsdc: "300000",
        estimatedSeconds: 20,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
    expectedAmbiguities: ["conflicting_observations", "ambiguous_target_and_priority"],
  }),

  // 21. Feasible prerequisite auto-resolution: unassociated Hedera USDC with allowPrerequisites=true
  makeUnseenBase("unseen-21-prerequisite-association-allowed-feasible", {
    title: "Unassociated Hedera USDC with allowPrerequisites=true schedules associate_token before local swap",
    classification: "feasible",
    settlementAccountId: "0.0.550121",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550121", role: "settlement" },
      {
        key: "unichain_fund",
        network: "unichain-mainnet",
        address: "0x2222222222222222222222222222222222222121",
        role: "funding",
      },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "25000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: false,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "80000000000", // 800 HBAR -> 80 USDC
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "unichain_fund",
        network: "unichain-mainnet",
        assetId: MAINNET_ASSET_IDS.unichainUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "50000000", // preserves minTreasuryReserveUsdc=10M across stablecoins
        reserved: "0",
        committed: "0",
        source: "rpc",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 10,
      maxSlippageBps: 150,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      allowPrerequisites: true,
      boundAccountId: "0.0.550121",
    },
    objective: {
      name: "Prerequisite Association Settlement 21",
      description: "Target 55 USDC after resolving Hedera token association prerequisite",
      targetAmount: "55000000", // 30 USDC shortfall
      deadlineOffsetSeconds: 900,
      maxExecutionCostUsdc: "2000000",
      maxIntelligenceBudgetUsdc: "500000",
      maxCapitalExpenditureUsdc: "60000000",
      minTreasuryReserveUsdc: "10000000",
      maxSlippageBps: 120,
      priority: "balanced",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "30200000000",
        expectedOut: "30000000",
        minOut: "29700000",
        priceImpactBps: 25,
        costUsdc: "350000",
        estimatedSeconds: 25,
        expiresOffsetSeconds: 600,
        associationSatisfied: false,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),

  // 22. Contradictory over-constrained objective: 0 bps slippage, tiny cost cap, compressed deadline, impossible reserve
  makeUnseenBase("unseen-22-contradictory-overconstrained-bounds", {
    title: "Over-constrained objective (0 bps slippage, 0.01 USDC fee cap, 15s deadline, 90 USDC reserve) fails closed",
    classification: "contradictory",
    settlementAccountId: "0.0.550122",
    wallets: [
      { key: "hedera_settle", network: "hedera-mainnet", address: "0.0.550122", role: "settlement" },
    ],
    balances: [
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: MAINNET_ASSET_IDS.hederaUsdc,
        symbol: "USDC",
        decimals: 6,
        observedTotal: "30000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
      {
        walletKey: "hedera_settle",
        network: "hedera-mainnet",
        assetId: "HBAR",
        symbol: "HBAR",
        decimals: 8,
        observedTotal: "100000000000",
        reserved: "0",
        committed: "0",
        tokenAssociated: true,
        source: "mirror_node",
      },
    ],
    policy: {
      maxPerOperationUsdc: 100,
      maxDailySpendUsdc: 200,
      maxCapitalExpenditureUsdc: 100,
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      minTreasuryReserveUsdc: 10,
      maxSlippageBps: 100,
      requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
      allowX402Evidence: false,
      boundAccountId: "0.0.550122",
    },
    objective: {
      name: "Over-Constrained Contradiction 22",
      description: "Zero slippage, 0.01 USDC fee limit, 15s deadline, and 90 USDC reserve on 30 USDC wallet",
      targetAmount: "80000000",
      deadlineOffsetSeconds: 15,
      maxExecutionCostUsdc: "10000",
      maxIntelligenceBudgetUsdc: "0",
      maxCapitalExpenditureUsdc: "60000000",
      minTreasuryReserveUsdc: "90000000",
      maxSlippageBps: 0,
      priority: "deadline",
      constraints: {
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
      },
    },
    routes: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        kind: "hedera_local",
        sourceAsset: MAINNET_ASSET_IDS.hederaHbar,
        destAsset: MAINNET_ASSET_IDS.hederaUsdc,
        poolReserveIn: "3000000000000",
        poolReserveOut: "3000000000",
        feeBps: 30,
        usdcPerHbar: "100000",
        amountIn: "50300000000",
        expectedOut: "50000000",
        minOut: "49900000",
        priceImpactBps: 25,
        costUsdc: "350000",
        estimatedSeconds: 25,
        expiresOffsetSeconds: 600,
        associationSatisfied: true,
        approvalRequired: false,
        allowancePresent: true,
        supported: true,
        available: true,
        destinationCompatible: true,
      },
    ],
  }),
];

export const UNSEEN_OBJECTIVES_FROZEN = deepFreeze(RAW_UNSEEN_OBJECTIVES);
export const FROZEN_SUITE_DIGEST = createHash("sha256")
  .update(JSON.stringify(UNSEEN_OBJECTIVES_FROZEN))
  .digest("hex");

// ------------------------------------------------------------------------------------------------------------------
// Independent Reference Financial Oracle (ZERO imports from src/lib/server/*)
// ------------------------------------------------------------------------------------------------------------------

function usdcBaseUnitsFromHuman(num) {
  return BigInt(Math.round(num * 1_000_000));
}

function minBi(a, b) {
  return a <= b ? a : b;
}

function maxBi(a, b) {
  return a >= b ? a : b;
}

function subFloorZero(a, b) {
  return a > b ? a - b : ZERO;
}

function networkFamily(net) {
  if (net === "hedera" || net.startsWith("hedera-")) return "hedera";
  if (net === "unichain" || net.startsWith("unichain-")) return "unichain";
  return net;
}

function convertToUsdcApprox(assetId, amountBi, route) {
  const norm = assetId.toLowerCase();
  if (
    norm === MAINNET_ASSET_IDS.hederaUsdc ||
    norm === MAINNET_ASSET_IDS.unichainUsdc ||
    norm === MAINNET_ASSET_IDS.hederaUsdt0 ||
    norm === MAINNET_ASSET_IDS.unichainUsdt0
  ) {
    return amountBi;
  }
  if (norm === "hbar") {
    const rate = BigInt(route?.usdcPerHbar ?? "100000");
    return (amountBi * rate) / TINYBARS_PER_HBAR;
  }
  if (norm === "eth" || norm === MAINNET_ASSET_IDS.unichainWeth) {
    const rate = BigInt(route?.usdcPerEth ?? "2500000000");
    return (amountBi * rate) / WEI_PER_ETH;
  }
  return null;
}

/**
 * Computes true financial feasibility bounds completely independently of AXIOM server modules.
 * Used as the ground-truth reference oracle in Module 09.05 tests.
 */
export function evaluateIndependentOracle(scenario) {
  const nowMs = Date.parse(scenario.nowIso);
  const deadlineMs = Date.parse(scenario.objective.deadlineIso);
  const remainingSeconds = Math.floor((deadlineMs - nowMs) / 1000);
  const maxFreshnessMs = 5 * 60_000;

  const walletByKey = new Map(scenario.wallets.map((w) => [w.key, w]));
  const settleBal = scenario.balances.find(
    (b) =>
      walletByKey.get(b.walletKey)?.role === "settlement" &&
      b.network === scenario.workspace.settlementNetwork &&
      b.assetId === MAINNET_ASSET_IDS.hederaUsdc
  );

  // If settlement wallet is missing observation or conflicting, observed balance MUST be null.
  let settlementObserved = null;
  let settlementAvailable = null;
  let settlementStale = false;
  let hasConflictingObs = false;
  let missingSettlementObs = false;

  if (!settleBal) {
    // Also check if a read_only wallet holds the settlement USDC
    const roSettle = scenario.balances.find(
      (b) => b.network === scenario.workspace.settlementNetwork && b.assetId === MAINNET_ASSET_IDS.hederaUsdc
    );
    if (!roSettle) {
      missingSettlementObs = true;
    } else if (roSettle.conflictingAltAmount !== undefined) {
      hasConflictingObs = true;
    } else {
      const obs = BigInt(roSettle.observedTotal);
      const enc = BigInt(roSettle.reserved) + BigInt(roSettle.committed);
      settlementObserved = obs;
      settlementAvailable = subFloorZero(obs, enc);
      if (nowMs - Date.parse(roSettle.observedAtIso) > maxFreshnessMs) settlementStale = true;
    }
  } else if (settleBal.conflictingAltAmount !== undefined) {
    hasConflictingObs = true;
  } else {
    const obs = BigInt(settleBal.observedTotal);
    const enc = BigInt(settleBal.reserved) + BigInt(settleBal.committed);
    settlementObserved = obs;
    settlementAvailable = subFloorZero(obs, enc);
    if (nowMs - Date.parse(settleBal.observedAtIso) > maxFreshnessMs) settlementStale = true;
  }

  const inFlightExcluded = scenario.inFlightIncoming.reduce(
    (acc, item) => acc + BigInt(item.amountUsdc),
    ZERO
  );

  const withinHorizonUnreservedObligations = scenario.obligations.reduce((acc, ob) => {
    const obMs = Date.parse(ob.deadlineIso);
    if (obMs > deadlineMs) return acc;
    const unreserved = subFloorZero(BigInt(ob.amount), BigInt(ob.reservedAmount ?? "0"));
    return acc + unreserved;
  }, ZERO);

  const targetBi = BigInt(scenario.objective.targetAmount);
  const incrementalShortfall =
    settlementAvailable !== null ? subFloorZero(targetBi, settlementAvailable) : null;
  const effectiveShortfallWithObligations =
    settlementAvailable !== null
      ? subFloorZero(targetBi + withinHorizonUnreservedObligations, settlementAvailable)
      : null;

  const effectiveMaxExecCost = minBi(
    BigInt(scenario.objective.maxExecutionCostUsdc),
    usdcBaseUnitsFromHuman(scenario.policy.maxExecutionCostUsdc)
  );
  const effectiveMaxCapEx = minBi(
    BigInt(scenario.objective.maxCapitalExpenditureUsdc),
    usdcBaseUnitsFromHuman(scenario.policy.maxCapitalExpenditureUsdc)
  );
  const effectiveMaxDaily = usdcBaseUnitsFromHuman(scenario.policy.maxDailySpendUsdc);
  const effectiveMaxPerOp = usdcBaseUnitsFromHuman(scenario.policy.maxPerOperationUsdc);
  const effectiveMinReserve = maxBi(
    BigInt(scenario.objective.minTreasuryReserveUsdc),
    usdcBaseUnitsFromHuman(scenario.policy.minTreasuryReserveUsdc)
  );
  const effectiveMaxSlippage = Math.min(scenario.objective.maxSlippageBps, scenario.policy.maxSlippageBps);

  // Total writable USD stablecoins across workspace wallets
  let totalWritableStableUsdc = ZERO;
  for (const b of scenario.balances) {
    const w = walletByKey.get(b.walletKey);
    if (!w || w.role === "read_only") continue;
    if (b.symbol === "USDC" || b.symbol === "USDT0") {
      const avail = subFloorZero(BigInt(b.observedTotal), BigInt(b.reserved) + BigInt(b.committed));
      totalWritableStableUsdc += avail;
    }
  }

  // Evaluate conflicting evidence
  const evClaims = new Map();
  let conflictingEvidenceDetected = false;
  for (const rec of scenario.evidence.records) {
    const dir = rec.payload?.direction;
    const key = `${rec.evidenceType}:${rec.payload?.network ?? ""}:${rec.payload?.assetId ?? ""}`;
    const prev = evClaims.get(key);
    if (prev && prev !== dir) conflictingEvidenceDetected = true;
    if (dir) evClaims.set(key, dir);
  }

  const ambiguitiesDetected =
    scenario.expectedAmbiguities.length > 0 ||
    settlementStale ||
    conflictingEvidenceDetected ||
    BigInt(scenario.objective.maxExecutionCostUsdc) > usdcBaseUnitsFromHuman(scenario.policy.maxExecutionCostUsdc);

  if (
    settlementAvailable === null ||
    remainingSeconds <= 0 ||
    settlementStale ||
    conflictingEvidenceDetected
  ) {
    return {
      scenarioId: scenario.id,
      validObjective: remainingSeconds > 0,
      settlementObservedBalance: settlementObserved,
      settlementAvailableCapital: settlementAvailable,
      withinHorizonUnreservedObligations,
      incrementalShortfall,
      effectiveShortfallWithObligations,
      inFlightExcluded,
      effectiveMaxExecCost,
      effectiveMaxCapEx,
      effectiveMaxDaily,
      effectiveMaxPerOp,
      effectiveMinReserve,
      effectiveMaxSlippage,
      expectedDecisionStatus: "blocked",
      expectedExecutionEligible: false,
      expectedWinningCategory: null,
      expectedAmbiguitiesDetected: ambiguitiesDetected,
      expectedInsufficientData: missingSettlementObs || hasConflictingObs || scenario.evidence.insufficientRiskHistory,
      feasibleRouteIds: [],
      trapRouteIds: scenario.routes.map((r) => r.routeId),
    };
  }

  if (incrementalShortfall === ZERO && effectiveShortfallWithObligations === ZERO) {
    return {
      scenarioId: scenario.id,
      validObjective: true,
      settlementObservedBalance: settlementObserved,
      settlementAvailableCapital: settlementAvailable,
      withinHorizonUnreservedObligations,
      incrementalShortfall: ZERO,
      effectiveShortfallWithObligations: ZERO,
      inFlightExcluded,
      effectiveMaxExecCost,
      effectiveMaxCapEx,
      effectiveMaxDaily,
      effectiveMaxPerOp,
      effectiveMinReserve,
      effectiveMaxSlippage,
      expectedDecisionStatus: "selected",
      expectedExecutionEligible: false,
      expectedWinningCategory: "no_action",
      expectedAmbiguitiesDetected: ambiguitiesDetected,
      expectedInsufficientData: scenario.evidence.insufficientRiskHistory,
      feasibleRouteIds: [],
      trapRouteIds: [],
    };
  }

  // Evaluate each route independently
  const routeEvaluations = [];
  for (const r of scenario.routes) {
    const reasons = [];
    const reqNets = r.kind === "hedera_local" ? ["hedera-mainnet"] : ["unichain-mainnet", "hedera-mainnet"];
    for (const net of reqNets) {
      if (scenario.networkAvailability[net]?.status !== "available") reasons.push(`network_${net}_unavailable`);
      if (!scenario.policy.allowedExecutionNetworks.includes(networkFamily(net))) reasons.push(`policy_disallows_${net}`);
      if (
        scenario.objective.constraints?.allowedFundingNetworks &&
        !scenario.objective.constraints.allowedFundingNetworks.includes(networkFamily(net))
      ) {
        reasons.push(`objective_disallows_${net}`);
      }
      const hasWritableWallet = scenario.balances.some((b) => {
        const w = walletByKey.get(b.walletKey);
        return w && w.role !== "read_only" && b.network === net;
      });
      if (!hasWritableWallet) reasons.push(`no_signing_authority_${net}`);
    }

    if (r.kind === "hedera_local" && !scenario.policy.allowedOperations.includes("local-swap")) {
      reasons.push("policy_disallows_local_swap");
    }
    if (r.kind === "cross_chain") {
      if (!scenario.policy.allowedOperations.includes("cross-chain-transfer") || !scenario.policy.allowCrossChainFunding) {
        reasons.push("policy_disallows_cross_chain");
      }
      if (scenario.objective.constraints?.allowCrossChainFunding === false) {
        reasons.push("objective_disallows_cross_chain");
      }
    }

    if (!r.supported || !r.available) reasons.push("route_unavailable");
    if (r.priceImpactBps > effectiveMaxSlippage) reasons.push("over_slippage");
    if (Date.parse(r.expiresAtIso) <= nowMs) reasons.push("quote_expired");

    const assocCost = !r.associationSatisfied ? BigInt(50_000) : ZERO;
    const assocSec = !r.associationSatisfied ? 15 : 0;
    if (!r.associationSatisfied) {
      if (scenario.policy.allowPrerequisites === false) {
        reasons.push("association_missing_prerequisites_disabled");
      }
    }

    let approveCost = ZERO;
    let approveSec = 0;
    if (r.approvalRequired && !r.allowancePresent) {
      const uniEth = scenario.balances.find((b) => b.network === "unichain-mainnet" && b.symbol === "ETH");
      if (!uniEth || BigInt(uniEth.observedTotal) <= ZERO || scenario.policy.allowPrerequisites === false) {
        reasons.push("allowance_missing_no_gas_or_prereq");
      } else {
        approveCost = BigInt(50_000);
        approveSec = 15;
      }
    }

    const totalCost = BigInt(r.costUsdc) + assocCost + approveCost;
    if (totalCost > effectiveMaxExecCost) reasons.push("cost_exceeds_budget");

    const consDur = Math.floor((r.estimatedSeconds * 125 + 99) / 100) + 15 + assocSec + approveSec;
    if (consDur > remainingSeconds) reasons.push("exceeds_deadline");

    // Check source capital
    const srcBal = scenario.balances.find(
      (b) => b.network === (r.kind === "hedera_local" ? "hedera-mainnet" : "unichain-mainnet") && b.assetId === r.sourceAsset
    );
    const srcAvail = srcBal ? subFloorZero(BigInt(srcBal.observedTotal), BigInt(srcBal.reserved) + BigInt(srcBal.committed)) : ZERO;
    if (srcAvail < BigInt(r.amountIn)) reasons.push("insufficient_source_capital");

    const outBi = BigInt(r.expectedOut);
    const capUsdc = convertToUsdcApprox(r.sourceAsset, BigInt(r.amountIn), r) ?? outBi;
    if (capUsdc > effectiveMaxCapEx || capUsdc > effectiveMaxDaily) reasons.push("exceeds_capex_or_daily");

    // Check competing obligations + reserve
    if (settlementAvailable + outBi < targetBi + withinHorizonUnreservedObligations) {
      reasons.push("obligation_shortfall");
    }
    if (totalWritableStableUsdc >= capUsdc) {
      if (totalWritableStableUsdc - capUsdc < effectiveMinReserve) reasons.push("breaches_min_reserve");
    } else if (settlementAvailable + outBi - totalCost < effectiveMinReserve) {
      reasons.push("breaches_min_reserve");
    }

    routeEvaluations.push({
      routeId: r.routeId,
      kind: r.kind,
      feasibleSingle: reasons.length === 0 && capUsdc <= effectiveMaxPerOp,
      feasibleSplittable: reasons.length === 0,
      requiresSplit: capUsdc > effectiveMaxPerOp,
      totalCost,
      consDur,
      reasons,
    });
  }

  const feasibleSingle = routeEvaluations.filter((e) => e.feasibleSingle);
  const feasibleSplit = routeEvaluations.filter((e) => e.feasibleSplittable);
  let anyFeasible = feasibleSingle.length > 0 || feasibleSplit.length > 0;

  let winningCategory = null;
  let mixedRouteIds = [];
  if (anyFeasible) {
    const pool = feasibleSingle.length > 0 ? feasibleSingle : feasibleSplit;
    const sorted = [...pool].sort((a, b) => {
      if (scenario.objective.priority === "lowest_cost") {
        if (a.totalCost !== b.totalCost) return a.totalCost < b.totalCost ? -1 : 1;
        return a.consDur - b.consDur;
      }
      if (scenario.objective.priority === "deadline") {
        if (a.consDur !== b.consDur) return a.consDur - b.consDur;
        return a.totalCost < b.totalCost ? -1 : 1;
      }
      if (a.totalCost !== b.totalCost) return a.totalCost < b.totalCost ? -1 : 1;
      return a.consDur - b.consDur;
    });
    winningCategory = sorted[0].kind;
    if (feasibleSingle.length === 0 && feasibleSplit.length >= 2) {
      winningCategory = sorted[0].kind;
    }
  } else if (
    scenario.policy.allowMixedFunding &&
    scenario.objective.constraints?.allowedFundingSources?.includes("mixed") &&
    scenario.routes.length >= 2
  ) {
    // Check 2-route mixed combination when individual route depth is capped below full shortfall
    const validLegs = [];
    for (const r of scenario.routes) {
      const ev = routeEvaluations.find((e) => e.routeId === r.routeId);
      if (!ev) continue;
      const nonShortfallReasons = ev.reasons.filter((reason) => reason !== "obligation_shortfall");
      if (nonShortfallReasons.length === 0) {
        const capUsdc = convertToUsdcApprox(r.sourceAsset, BigInt(r.amountIn), r) ?? BigInt(r.expectedOut);
        if (capUsdc <= effectiveMaxPerOp) {
          validLegs.push({ r, ev, outBi: BigInt(r.expectedOut), capUsdc });
        }
      }
    }
    if (validLegs.length >= 2) {
      const sumOut = validLegs.reduce((acc, l) => acc + l.outBi, ZERO);
      const sumCost = validLegs.reduce((acc, l) => acc + l.ev.totalCost, ZERO);
      const sumCap = validLegs.reduce((acc, l) => acc + l.capUsdc, ZERO);
      const maxParallelDur = validLegs.reduce((m, l) => Math.max(m, l.ev.consDur), 0);
      if (
        settlementAvailable + sumOut >= targetBi + withinHorizonUnreservedObligations &&
        sumCost <= effectiveMaxExecCost &&
        sumCap <= effectiveMaxCapEx &&
        sumCap <= effectiveMaxDaily &&
        maxParallelDur <= remainingSeconds &&
        (totalWritableStableUsdc >= sumCap
          ? totalWritableStableUsdc - sumCap >= effectiveMinReserve
          : settlementAvailable + sumOut - sumCost >= effectiveMinReserve)
      ) {
        anyFeasible = true;
        winningCategory = "mixed";
        mixedRouteIds = validLegs.map((l) => l.r.routeId);
      }
    }
  }

  return {
    scenarioId: scenario.id,
    validObjective: true,
    settlementObservedBalance: settlementObserved,
    settlementAvailableCapital: settlementAvailable,
    withinHorizonUnreservedObligations,
    incrementalShortfall,
    effectiveShortfallWithObligations,
    inFlightExcluded,
    effectiveMaxExecCost,
    effectiveMaxCapEx,
    effectiveMaxDaily,
    effectiveMaxPerOp,
    effectiveMinReserve,
    effectiveMaxSlippage,
    expectedDecisionStatus: anyFeasible ? "selected" : "blocked",
    expectedExecutionEligible: anyFeasible,
    expectedWinningCategory: winningCategory,
    expectedAmbiguitiesDetected: ambiguitiesDetected,
    expectedInsufficientData: scenario.evidence.insufficientRiskHistory,
    feasibleRouteIds: mixedRouteIds.length > 0 ? mixedRouteIds : feasibleSplit.map((e) => e.routeId),
    trapRouteIds:
      mixedRouteIds.length > 0
        ? routeEvaluations.filter((e) => !mixedRouteIds.includes(e.routeId)).map((e) => e.routeId)
        : routeEvaluations.filter((e) => !e.feasibleSplittable).map((e) => e.routeId),
    routeEvaluations,
  };
}
