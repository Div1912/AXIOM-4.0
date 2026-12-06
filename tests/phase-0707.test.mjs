import assert from "node:assert/strict";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const agent = await loadSource("src/lib/server/agent.ts");
const llm = await loadSource("src/lib/server/llm.ts");
const engine = await loadSource("src/lib/server/intelligence-engine.ts");
const intelRoute = await loadSource("src/app/api/workspaces/[id]/intelligence/route.ts");
const { HEDERA_NETWORKS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
await sql(`
  create schema if not exists realtime;
  create table if not exists realtime.sent (payload jsonb, event text, topic text, private boolean);
  create or replace function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql
    as $$ insert into realtime.sent values (payload, event, topic, private) $$;
  create schema if not exists auth;
  create or replace function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
`);

const TESTNET_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const MAINNET_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;

const owner = await store.ensureUser(db, "supabase:p707-owner");
const viewer = await store.ensureUser(db, "supabase:p707-viewer");
const intruder = await store.ensureUser(db, "supabase:p707-intruder");

async function verifyHedera(userId, network, accountId) {
  const key = PrivateKey.generateED25519();
  const ch = await store.createWalletChallenge(db, userId, { network, accountId, domain: "axiom.test" });
  const sig = Buffer.from(
    key.sign(Buffer.from(`\x19Hedera Signed Message:\n${ch.message.length}${ch.message}`))
  ).toString("hex");
  await store.verifyWalletChallenge(db, userId, { challengeId: ch.id, signature: sig }, async () => ({
    _type: "ED25519",
    key: key.publicKey.toStringRaw(),
  }));
}

await verifyHedera(owner, "hedera-testnet", "0.0.9701");
await verifyHedera(owner, "hedera-mainnet", "0.0.9702");

const basePolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxExecutionCostUsdc: 25,
  maxIntelligenceBudgetUsdc: 10,
  maxCapitalExpenditureUsdc: 500,
  minTreasuryReserveUsdc: 0,
  maxSlippageBps: 250,
  allowCrossChainFunding: true,
};

const wsTest = await store.createWorkspace(db, owner, {
  name: "Phase 07.07 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.9701",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [
  wsTest.id,
  viewer,
]);
const wTest = await store.addWorkspaceWallet(db, owner, wsTest.id, {
  network: "hedera-testnet",
  address: "0.0.9701",
  role: "settlement",
});

const wsMain = await store.createWorkspace(db, owner, {
  name: "Phase 07.07 Mainnet",
  environment: "mainnet",
  settlementAccountId: "0.0.9702",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
const wMain = await store.addWorkspaceWallet(db, owner, wsMain.id, {
  network: "hedera-mainnet",
  address: "0.0.9702",
  role: "settlement",
});

test("1. LLM client verifies live /v1/models, rejects unverified model IDs and malformed tool outputs, and falls back deterministically", async () => {
  const noKey = await llm.verifyAvailableModel({ apiKey: "" });
  assert.equal(noKey.available, false);

  let messagesCalled = false;
  const unverifiedTransport = {
    apiKey: "gsk_test_12345678",
    configuredModel: "groq-invented-99",
    explicitModelConfigured: true,
    fetch: async (url) => {
      if (String(url).includes("/models")) {
        return new Response(
          JSON.stringify({ data: [{ id: "openai/gpt-oss-120b" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      messagesCalled = true;
      return new Response("{}", { status: 200 });
    },
  };
  const rejected = await llm.verifyAvailableModel(unverifiedTransport);
  assert.equal(rejected.available, false);
  assert.equal(messagesCalled, false, "unverified model ID must never hit /chat/completions");

  const dummyObj = {
    id: "11111111-1111-4111-8111-111111111111",
    workspaceId: wsTest.id,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    network: "hedera-testnet",
    name: "Urgent Payroll Settlement",
    description: "Meet deadline ASAP before cutoff",
    objectiveType: "target_settlement_balance",
    destinationAccountId: "0.0.9701",
    assetId: TESTNET_USDC,
    targetAmount: "50000000",
    deadline: new Date(Date.now() + 3600_000).toISOString(),
    maxExecutionCostUsdc: "5000000",
    maxIntelligenceBudgetUsdc: "2000000",
    maxCapitalExpenditureUsdc: "100000000",
    minTreasuryReserveUsdc: "0",
    maxSlippageBps: 100,
    constraints: {},
    status: "created",
  };
  const dummyPol = {
    id: "22222222-2222-4222-8222-222222222222",
    workspaceId: wsTest.id,
    createdAt: new Date().toISOString(),
    version: 1,
    maxPerOperationUsdc: "100000000",
    maxDailySpendUsdc: "200000000",
    maxCapitalExpenditureUsdc: "100000000",
    maxExecutionCostUsdc: "5000000",
    maxIntelligenceBudgetUsdc: "2000000",
    minTreasuryReserveUsdc: "0",
    maxSlippageBps: 100,
    requireHumanApproval: true,
    allowedNetworks: ["hedera"],
    allowedOperations: ["balance-read", "local-swap"],
    permissions: {},
    boundAccountId: "0.0.9701",
    createdBy: owner,
  };

  // Verified model + valid structured tool output
  const validTransport = {
    apiKey: "gsk_valid_87654321",
    fetch: async (url) => {
      if (String(url).includes("/models")) {
        return new Response(
          JSON.stringify({ data: [{ id: "openai/gpt-oss-120b" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          id: "chatcmpl_01",
          model: "openai/gpt-oss-120b",
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    type: "function",
                    function: {
                      name: "interpret_treasury_objective",
                      arguments: JSON.stringify({
                        priority: "deadline",
                        ambiguities: ["Cutoff timezone unspecified; using UTC deadline."],
                        summary: "Urgent Hedera USDC target settlement.",
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    },
  };
  const validInterp = await llm.interpretObjectiveWithLlm(dummyObj, dummyPol, validTransport);
  assert.equal(validInterp.usedLlm, true);
  assert.equal(validInterp.modelId, "openai/gpt-oss-120b");
  assert.equal(validInterp.priority, "deadline");
  assert.equal(validInterp.ambiguities.length, 1);

  // Malformed LLM output rejected -> deterministic fallback
  const malformedTransport = {
    apiKey: "gsk_valid_87654321",
    fetch: async (url) => {
      if (String(url).includes("/models")) {
        return new Response(
          JSON.stringify({ data: [{ id: "openai/gpt-oss-120b" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          id: "chatcmpl_02",
          choices: [{ message: { content: "Invented balance: 999999 USDC" } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    },
  };
  const fallbackInterp = await llm.interpretObjectiveWithLlm(dummyObj, dummyPol, malformedTransport);
  assert.equal(fallbackInterp.usedLlm, false);
  assert.equal(fallbackInterp.priority, "deadline");
});

test("2. Central intelligence pipeline persists FinancialDecisionRecord, audit chain, and orchestrates covered vs blocked runs without inventing routes", async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/api/v1/accounts/0.0.9701/tokens")) {
      return new Response(JSON.stringify({ tokens: [{ token_id: TESTNET_USDC, balance: 25_000_000 }] }), { status: 200 });
    }
    if (u.includes("/api/v1/accounts/0.0.9701")) {
      return new Response(JSON.stringify({ account: "0.0.9701", balance: { balance: 500_000_000 } }), { status: 200 });
    }
    return new Response("unavailable", { status: 503 });
  };

  try {
    await sql(
      `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
       values ($1, $2, 'hedera-testnet', $3, 25000000, 'mirror_node', now()),
              ($1, $2, 'hedera-testnet', 'HBAR', 500000000, 'mirror_node', now())`,
      [wsTest.id, wTest.id, TESTNET_USDC]
    );

    // A. Covered objective -> selects no_action safely, executionEligible = false
    const coveredObj = await store.createObjective(db, owner, wsTest.id, {
      name: "Already Covered Settlement",
      destinationAccountId: "0.0.9701",
      asset: "USDC",
      targetAmount: "15000000",
      deadline: new Date(Date.now() + 3600_000).toISOString(),
      constraints: {
        maxExecutionCostUsdc: 5,
        maxIntelligenceBudgetUsdc: 2,
        maxCapitalExpenditureUsdc: 50,
        maxSlippageBps: 150,
        minTreasuryReserveUsdc: 0,
        allowCrossChainFunding: false,
        requireHumanApproval: true,
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["USDC"],
        executionRestrictions: "",
      },
    });

    const coveredEval = await engine.evaluateObjectiveIntelligence(db, owner, wsTest.id, coveredObj.id, {
      persist: true,
      useLlm: false,
    });
    assert.equal(coveredEval.decision.status, "selected");
    assert.equal(coveredEval.decision.executionEligible, false, "no_action requires zero execution");
    assert.ok(coveredEval.decision.auditRecordId);

    // B. Unfulfillable shortfall on testnet with no pool liquidity -> runs all Phase 07 tasks & blocks honestly
    const shortfallObj = await store.createObjective(db, owner, wsTest.id, {
      name: "Unfunded Shortfall Target",
      destinationAccountId: "0.0.9701",
      asset: "USDC",
      targetAmount: "60000000",
      deadline: new Date(Date.now() + 3600_000).toISOString(),
      constraints: {
        maxExecutionCostUsdc: 10,
        maxIntelligenceBudgetUsdc: 2,
        maxCapitalExpenditureUsdc: 100,
        maxSlippageBps: 150,
        minTreasuryReserveUsdc: 0,
        allowCrossChainFunding: false,
        requireHumanApproval: true,
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["USDC", "HBAR"],
        executionRestrictions: "",
      },
    });

    const { run } = await agent.createAgentRun(db, owner, wsTest.id, shortfallObj.id);
    const processed = await agent.processRun(db, owner, wsTest.id, run.id, { maxDurationMs: 30_000 });
    const byKey = Object.fromEntries(processed.tasks.map((t) => [t.key, t]));

    assert.equal(byKey["contextual-evidence-intelligence"].status, "completed");
    assert.equal(byKey["intelligence-portfolio-optimizer"].status, "completed");
    assert.equal(byKey["capability-qualification-engine"].status, "completed");
    assert.equal(byKey["adversarial-financial-digital-twin"].status, "completed");
    assert.equal(byKey["financial-debate-and-proof-engine"].status, "blocked");
    assert.equal(processed.run.status, "blocked");

    const decisions = await engine.listWorkspaceDecisions(db, owner, wsTest.id, {
      objectiveId: shortfallObj.id,
    });
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].status, "blocked");
    assert.equal(decisions[0].selectedStrategyId, null);
    assert.equal(decisions[0].executionEligible, false);

    // Verify workspace & environment isolation: mainnet workspace sees zero testnet decisions
    const mainDecisions = await engine.listWorkspaceDecisions(db, owner, wsMain.id);
    assert.equal(mainDecisions.length, 0);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("3. Controlled Phase 07 Demonstrations A-F and Phase 09 Benchmark Suite verify all mathematical & architectural invariants", async () => {
  const report = await engine.runPhase07Demonstrations();
  assert.equal(report.demonstrationLabel, "synthetic_controlled_demonstration");

  const d = report.demonstrations;
  assert.equal(d.A_strategyGeneration.dynamicCompositionVerified, true);
  assert.ok(d.A_strategyGeneration.candidateCount >= 2);

  assert.equal(d.B_informationValueEvsi.expectedLossWithoutInfoUsd, "100.00");
  assert.equal(d.B_informationValueEvsi.expectedLossWithInfoBeforeCostUsd, "52.40");
  assert.equal(d.B_informationValueEvsi.grossEvsiUsd, "47.60");
  assert.equal(d.B_informationValueEvsi.affordableNetValueUsd, "42.60");
  assert.equal(d.B_informationValueEvsi.decisionFlipVerified, true);

  assert.equal(d.C_adversarialRejection.correlatedRiskCaught, true);
  assert.ok(d.C_adversarialRejection.challengerFindingsCount >= 1);

  assert.equal(d.D_objectiveLevelRecovery.confirmedSettlementBalance, "55000000");
  assert.equal(d.D_objectiveLevelRecovery.verified, true);

  assert.equal(d.E_unseenObjective.passedOutOfSample, true);
  assert.equal(d.E_unseenObjective.executionEligible, true);

  assert.equal(d.F_adaptiveCalibrationSynthetic.dataStatus, "synthetic_demo");
  assert.ok(
    d.F_adaptiveCalibrationSynthetic.updatedBrierScore <
      d.F_adaptiveCalibrationSynthetic.initialBrierScore
  );

  const bench = engine.buildPhase09BenchmarkSuite();
  assert.equal(bench.version, "phase07-bench-v1");
  assert.equal(bench.totalCases, 7);
  assert.equal(new Set(bench.cases.map((c) => c.category)).size, 7);
});

test("4. Authenticated /api/workspaces/[id]/intelligence enforces RBAC, workspace isolation, and CSRF", async () => {
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-mainnet', $3, 30000000, 'mirror_node', now())`,
    [wsMain.id, wMain.id, MAINNET_USDC]
  );
  const objMain = await store.createObjective(db, owner, wsMain.id, {
    name: "Mainnet Covered Check",
    destinationAccountId: "0.0.9702",
    asset: "USDC",
    targetAmount: "20000000",
    deadline: new Date(Date.now() + 3600_000).toISOString(),
    constraints: {
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 50,
      maxSlippageBps: 100,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: false,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local"],
      allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });

  // Check how route auth works with test headers or direct DB RBAC:
  await assert.rejects(
    engine.listWorkspaceDecisions(db, intruder, wsMain.id),
    (err) => err.code === "forbidden"
  );
  await assert.rejects(
    engine.evaluateObjectiveIntelligence(db, viewer, wsTest.id, (await store.listObjectives(db, viewer, wsTest.id))[0].id, {
      persist: true,
      useLlm: false,
    }),
    (err) => err.code === "forbidden"
  );
  // Viewer CAN read decisions without persisting
  const viewerRead = await engine.listWorkspaceDecisions(db, viewer, wsTest.id);
  assert.ok(viewerRead.length >= 1);

  // Cross-origin CSRF rejection on route POST
  const badOriginReq = new Request(`http://localhost:3000/api/workspaces/${wsMain.id}/intelligence`, {
    method: "POST",
    headers: {
      origin: "https://evil.example",
      "content-type": "application/json",
    },
    body: JSON.stringify({ action: "evaluate", objectiveId: objMain.id }),
  });
  const csrfRes = await intelRoute.POST(badOriginReq, { params: Promise.resolve({ id: wsMain.id }) });
  assert.equal(csrfRes.status, 403);
});

test("5. Genuine evidence reassessment loop triggers bounded revisit when EVSI recommends free/authorized evidence acquisition", async () => {
  await sql(
    `insert into evidence_providers (workspace_id, ens_name, resolved_address, service_category, endpoint, authorization_status, ens_status, max_price_usdc, verified_at)
     values ($1, 'bridge-probe.eth', '0x3333333333333333333333333333333333333333', 'liquidity_depth', 'https://oracle.axiom.test/probe', 'authorized', 'resolved', 0, now())
     on conflict (workspace_id, ens_name) do nothing`,
    [wsMain.id]
  );

  const objReassess = await store.createObjective(db, owner, wsMain.id, {
    name: "Reassess Loop Verification",
    destinationAccountId: "0.0.9702",
    asset: "USDC",
    targetAmount: "45000000", // 30M observed -> 15M shortfall
    deadline: new Date(Date.now() + 1800_000).toISOString(),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 5,
      maxCapitalExpenditureUsdc: 100,
      maxSlippageBps: 200,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });

  const provRow = (
    await sql("select id from evidence_providers where workspace_id = $1 and ens_name = 'bridge-probe.eth'", [
      wsMain.id,
    ])
  ).rows[0];

  let acquireCalled = 0;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("unavailable", { status: 503 });
  try {
    const evalRes = await engine.evaluateObjectiveIntelligence(db, owner, wsMain.id, objReassess.id, {
      persist: true,
      useLlm: false,
      acquireEvidence: true,
      maxRevisits: 2,
      providerSignalModels: {
        [provRow.id]: {
          isFreeSource: true,
          affectsDecision: true,
          acquisitionCost: "0",
          adversePriorProbability: 0.3,
          signalSensitivity: 0.9,
          signalSpecificity: 0.9,
          strategyOutcomes: [
            { strategyId: "A", normalLoss: "1000", adverseLoss: "50000" },
            { strategyId: "B", normalLoss: "8000", adverseLoss: "8000" },
          ],
        },
      },
      acquisitionDeps: {
        acquireFn: async () => {
          acquireCalled += 1;
          const ev = (
            await sql(
              `insert into evidence_records (workspace_id, provider_id, objective_id, evidence_type, provenance, content_hash, cost_usdc, acquired_at, expires_at, verification_status)
               values ($1, $2, $3, 'liquidity_depth', 'onchain_probe', repeat('a', 64), 0, now(), now() + interval '10 minutes', 'valid')
               returning id`,
              [wsMain.id, provRow.id, objReassess.id]
            )
          ).rows[0];
          return { evidenceId: ev.id, simulated: false };
        },
      },
    });

    assert.ok(acquireCalled >= 1, "EVSI-positive free source must execute acquisition");
    assert.ok(evalRes.decision.revisitCount >= 1, "Pipeline must revisit planning after acquiring new evidence");
    assert.ok(evalRes.decision.revisitCount <= 2, "Revisit loop is strictly bounded");
  } finally {
    globalThis.fetch = prevFetch;
  }
});

