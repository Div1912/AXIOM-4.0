import assert from "node:assert/strict";
import test from "node:test";
import { installMockBrowserGlobals, loadSource } from "./helpers/test-env.mjs";

const memoryStorage = installMockBrowserGlobals();
const networks = await loadSource("src/lib/networks.ts");
const storage = await loadSource("src/lib/workspace-storage.ts");
const hederaMirror = await loadSource("src/lib/wallets/hedera-mirror.ts");
const unichainRpc = await loadSource("src/lib/wallets/unichain-rpc.ts");

test("verified network constants and validators", () => {
  assert.equal(networks.HEDERA_NETWORKS.testnet.usdcAsset.identifier, "0.0.429274");
  assert.equal(networks.HEDERA_NETWORKS.mainnet.usdcAsset.identifier, "0.0.456858");
  assert.equal(networks.UNICHAIN_NETWORKS["unichain-sepolia"].numericChainId, 1301);
  assert.equal(networks.UNICHAIN_NETWORKS["unichain-mainnet"].numericChainId, 130);
  assert.equal(networks.isValidHederaAccountId("0.0.12345"), true);
  assert.equal(networks.isValidHederaAccountId("0x1234"), false);
  assert.equal(networks.getUnichainEnvFromChainId(1301), "unichain-sepolia");
  assert.equal(networks.getUnichainEnvFromChainId(130), "unichain-mainnet");
  assert.equal(networks.getUnichainEnvFromChainId(1), null);
});

test("workspace storage strictly strips secret fields", () => {
  const wsId = storage.generateWorkspaceId();
  assert.ok(wsId.startsWith("axiom_ws_"));

  storage.upsertWorkspace({
    id: wsId,
    name: "Institutional Treasury A",
    environment: "testnet",
    settlementNetwork: "hedera",
    settlementAccountId: "0.0.4829100",
    defaultSettlementAsset: "USDC",
    displayCurrency: "USD",
    mode: "wallet",
    policy: {
      ...storage.DEFAULT_FINANCIAL_POLICY,
      boundAccountId: "0.0.4829100",
    },
    completedOnboarding: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    privateKey: "0xdeadbeef",
    seedPhrase: "abandon abandon abandon",
    mnemonic: "secret words",
  });

  const loaded = storage.getActiveWorkspace();
  assert.ok(loaded);
  assert.equal(loaded.id, wsId);
  assert.equal(loaded.name, "Institutional Treasury A");
  assert.equal(loaded.policy.requireHumanApproval, true);
  assert.equal(loaded.policy.allowCrossChainFunding, false);

  const rawSaved = memoryStorage.get("axiom.treasury.workspaces.v1");
  assert.ok(rawSaved);
  assert.equal(rawSaved.includes("privateKey"), false);
  assert.equal(rawSaved.includes("seedPhrase"), false);
  assert.equal(rawSaved.includes("mnemonic"), false);

  storage.clearActiveWorkspace();
  assert.equal(storage.getActiveWorkspace(), null);
});

test("hedera mirror and unichain rpc inspect handles invalid, missing, and valid responses deterministically", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.includes("/accounts/0.0.999999999")) {
      return new Response(JSON.stringify({ _status: { messages: [{ message: "Not found" }] } }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (urlStr.includes("/accounts/0.0.800/tokens")) {
      return new Response(JSON.stringify({ tokens: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (urlStr.includes("/accounts/0.0.800")) {
      return new Response(
        JSON.stringify({
          account: "0.0.800",
          evm_address: "0x0000000000000000000000000000000000000320",
          balance: { balance: 8875703655600000, timestamp: "1733376000.000000000" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (urlStr.includes("unichain.org") && init?.body) {
      const payload = JSON.parse(String(init.body));
      const result =
        payload.method === "eth_getBalance"
          ? "0x004d73aa2bc21800" // ~0.0218 ETH
          : "0x0000000000000000000000000000000000000000000000000000000002faf080"; // 50.00 USDC
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: payload.id ?? 1, result }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected offline fetch URL in test: ${urlStr}`);
  };

  try {
    const invalidHedera = await hederaMirror.inspectHederaAccount("not-hedera", "testnet");
    assert.equal(invalidHedera.status, "error");
    assert.equal(invalidHedera.hbarBalance, null);

    const missingHedera = await hederaMirror.inspectHederaAccount("0.0.999999999", "testnet");
    assert.equal(missingHedera.status, "unavailable");
    assert.equal(missingHedera.existsOnNetwork, false);
    assert.equal(missingHedera.hbarBalance, null);

    const liveHedera = await hederaMirror.inspectHederaAccount("0.0.800", "testnet");
    assert.equal(liveHedera.status, "ready");
    assert.equal(liveHedera.existsOnNetwork, true);
    assert.ok(liveHedera.hbarBalance !== null);
    assert.equal(liveHedera.usdcAssociated, false);

    // Zero-balance USDC association verified via ?token.id=0.0.429274 and cache: no-store
    let inspectPhase = 1;
    const seenInits = [];
    globalThis.fetch = async (url, init) => {
      seenInits.push({ url: String(url), cache: init?.cache });
      const u = String(url);
      if (u.includes("/accounts/0.0.777777/tokens?token.id=0.0.429274")) {
        return new Response(
          JSON.stringify({
            tokens: inspectPhase === 1 ? [] : [{ token_id: "0.0.429274", balance: 0, decimals: 6 }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("/accounts/0.0.777777/tokens?limit=100")) {
        return new Response(JSON.stringify({ tokens: [], links: { next: null } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("/accounts/0.0.777777")) {
        const tinybars = inspectPhase === 1 ? 1100_00000000 : 1098_96800000;
        return new Response(
          JSON.stringify({
            account: "0.0.777777",
            evm_address: "0x00000000000000000000000000000000000bde31",
            balance: { balance: tinybars, timestamp: "1733376000.000000000" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error(`Unexpected offline fetch URL in test: ${u}`);
    };

    const beforeAssoc = await hederaMirror.inspectHederaAccount("0.0.777777", "testnet", { forceFresh: true });
    assert.equal(beforeAssoc.hbarBalance, "1,100.00");
    assert.equal(beforeAssoc.usdcAssociated, false);

    inspectPhase = 2;
    const afterAssocZeroBal = await hederaMirror.inspectHederaAccount("0.0.777777", "testnet", { forceFresh: true });
    assert.equal(afterAssocZeroBal.hbarBalance, "1,098.968");
    assert.equal(afterAssocZeroBal.usdcAssociated, true);
    assert.equal(afterAssocZeroBal.usdcBalance, "0.00");
    assert.equal(afterAssocZeroBal.usdcBaseUnits, "0");
    assert.ok(seenInits.every((entry) => entry.cache === "no-store"));
    assert.ok(seenInits.some((entry) => entry.url.includes("/tokens?token.id=0.0.429274")));

    // Verify workspace-api preserves explicit zero-balance association vs unassociated state
    const workspaceApi = await loadSource("src/lib/workspace-api.ts");
    const assocZeroSummary = {
      workspace: {
        id: "ws-1",
        ownerId: "u-1",
        name: "T",
        environment: "testnet",
        settlementNetwork: "hedera-testnet",
        settlementAccountId: "0.0.777777",
        settlementAsset: "USDC",
        displayCurrency: "USD",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      assets: [
        {
          walletId: "w-1",
          walletAddress: "0.0.777777",
          walletRole: "settlement",
          network: "hedera-testnet",
          assetId: "HBAR",
          symbol: "HBAR",
          decimals: 8,
          amount: "109896800000",
          valuationUsd: null,
          valuationBasis: "unpriced",
          source: "mirror_node",
          observedAt: "2026-01-01T00:00:00.000Z",
          stale: false,
          availability: "ready",
          tokenAssociated: true,
          reservedAmount: "0",
          committedAmount: "0",
          inFlightAmount: "0",
          finalizedAfterObservationAmount: "0",
          availableAmount: "109896800000",
        },
        {
          walletId: "w-1",
          walletAddress: "0.0.777777",
          walletRole: "settlement",
          network: "hedera-testnet",
          assetId: "0.0.429274",
          symbol: "USDC",
          decimals: 6,
          amount: "0",
          valuationUsd: "0.000000",
          valuationBasis: "usdc_par",
          source: "mirror_node",
          observedAt: "2026-01-01T00:00:00.000Z",
          stale: false,
          availability: "ready",
          tokenAssociated: true,
          reservedAmount: "0",
          committedAmount: "0",
          inFlightAmount: "0",
          finalizedAfterObservationAmount: "0",
          availableAmount: "0",
        },
      ],
      calculationInputs: { observationErrors: [] },
    };
    const zeroAssocInsp = workspaceApi.toHederaInspectionFromSummary(assocZeroSummary);
    assert.equal(zeroAssocInsp.usdcAssociated, true);
    assert.equal(zeroAssocInsp.usdcBalance, "0.00");

    const unassocSummary = {
      ...assocZeroSummary,
      assets: [assocZeroSummary.assets[0], { ...assocZeroSummary.assets[1], tokenAssociated: false }],
    };
    const unassocInsp = workspaceApi.toHederaInspectionFromSummary(unassocSummary);
    assert.equal(unassocInsp.usdcAssociated, false);
    assert.equal(unassocInsp.usdcBalance, null);

    const missingObsSummary = { ...assocZeroSummary, assets: [] };
    const missingInsp = workspaceApi.toHederaInspectionFromSummary(missingObsSummary);
    assert.equal(missingInsp.status, "unavailable");
    assert.equal(missingInsp.usdcAssociated, null);

    globalThis.fetch = async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes("unichain.org") && init?.body) {
        const payload = JSON.parse(String(init.body));
        const result =
          payload.method === "eth_getBalance"
            ? "0x004d73aa2bc21800" // ~0.0218 ETH
            : "0x0000000000000000000000000000000000000000000000000000000002faf080"; // 50.00 USDC
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: payload.id ?? 1, result }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error(`Unexpected offline fetch URL in test: ${urlStr}`);
    };

    const invalidEvm = await unichainRpc.inspectUnichainAccount("0xbad", "unichain-sepolia");
    assert.equal(invalidEvm.status, "error");
    assert.equal(invalidEvm.nativeEthBalance, null);

    const liveUnichain = await unichainRpc.inspectUnichainAccount(
      "0x0000000000000000000000000000000000000001",
      "unichain-sepolia"
    );
    assert.equal(liveUnichain.status, "ready");
    assert.equal(liveUnichain.nativeEthBalance, "0.0218");
    assert.equal(liveUnichain.usdcBalance, "50.00");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
