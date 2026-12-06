import assert from "node:assert/strict";
import test from "node:test";
import { PrecheckStatusError, PrivateKey, Status, Transaction, TransactionId } from "@hiero-ledger/sdk";
import { decodeFunctionData, encodeFunctionResult, parseAbi } from "viem";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

// Offline: the Mirror Node is mocked at fetch and submission at Transaction.execute. Nothing reaches a network.
const agentKey = PrivateKey.generateECDSA();
const edKey = PrivateKey.generateED25519();
Object.assign(process.env, { HEDERA_AGENT_EXECUTION: "testnet", HEDERA_OPERATOR_ID: "0.0.7001", HEDERA_OPERATOR_KEY: agentKey.toStringDer() });
delete process.env.AXIOM_ENVIRONMENT;

const store = await loadSource("src/lib/server/store.ts");
const hedera = await loadSource("src/lib/server/hedera.ts");
const sauce = await loadSource("src/lib/server/saucerswap.ts");
const exec = await loadSource("src/lib/server/execution.ts");
const { HEDERA_NETWORKS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
await sql(`create schema realtime; create table realtime.sent (payload jsonb, event text, topic text, private boolean);
  create function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql
    as $$ insert into realtime.sent values (payload, event, topic, private) $$;
  create schema auth; create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);

const USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const { router: ROUTER, whbar: WHBAR } = sauce.SAUCERSWAP.testnet;
const PAIR = "0xf25a66c45c9bc839127ef51fb157180afccde45f";
const ABI = parseAbi([
  "function getPair(address,address) view returns (address)",
  "function getReserves() view returns (uint112,uint112,uint32)",
  "function token0() view returns (address)",
  "function getAmountsOut(uint256,address[]) view returns (uint256[])",
  "function getAmountsIn(uint256,address[]) view returns (uint256[])",
  "function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])",
  "function swapETHForExactTokens(uint256,address[],address,uint256) payable returns (uint256[])",
]);

// Mutable mock chain state (reserves match the observed testnet pool's order of magnitude).
const s = { pool: true, rIn: BigInt(83_300_000_000), rOut: BigInt(2_580_000), shift: BigInt(0), hbar: 1_000_000_000, associated: true, auto: "0",
  simFail: false, record: null, recordMisses: 0, mirrorUp: true };
const keys = { "0.0.7001": { _type: "ECDSA_SECP256K1", key: agentKey.publicKey.toStringRaw() }, "0.0.7002": { _type: "ED25519", key: edKey.publicKey.toStringRaw() } };
const out = (a) => (a * BigInt(9970) * (s.rOut - s.shift)) / (s.rIn * BigInt(10_000) + a * BigInt(9970));
const inFor = (b) => (s.rIn * b * BigInt(10_000)) / ((s.rOut - s.shift - b) * BigInt(9970)) + BigInt(1);
const contractCalls = [];

globalThis.fetch = async (input, init) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const p = url.pathname;
  if (!s.mirrorUp) return new Response("down", { status: 503 });
  if (p === "/api/v1/contracts/call") {
    const body = JSON.parse(init.body);
    contractCalls.push(body);
    const { functionName, args } = decodeFunctionData({ abi: ABI, data: body.data });
    const res = (result) => Response.json({ result: encodeFunctionResult({ abi: ABI, functionName, result }) });
    if (functionName === "getPair") return res(s.pool ? PAIR : `0x${"0".repeat(40)}`);
    if (functionName === "getReserves") return res([s.rIn, s.rOut - s.shift, 0]);
    if (functionName === "token0") return res(hedera.evmAddress(WHBAR));
    if (functionName === "getAmountsOut") return res([args[0], out(args[0])]);
    if (functionName === "getAmountsIn") return res([inFor(args[0]), args[0]]);
    if (s.simFail) return Response.json({ _status: { messages: [{ message: "CONTRACT_REVERT_EXECUTED", detail: "INSUFFICIENT_OUTPUT_AMOUNT" }] } }, { status: 400 });
    if (body.estimate) return Response.json({ result: "0x25b59" });
    return res([BigInt(body.value), functionName === "swapExactETHForTokens" ? out(BigInt(body.value)) : args[0]]);
  }
  if (p === "/api/v1/network/fees") return Response.json({ fees: [{ gas: 190, transaction_type: "ContractCall" }] });
  if (p === "/api/v1/network/nodes") return Response.json({ nodes: [{ node_id: 0 }] });
  const tx = p.match(/^\/api\/v1\/(transactions|contracts\/results)\/(.+)$/);
  if (tx) {
    if (!s.record || (tx[1] === "transactions" && s.recordMisses-- > 0)) return new Response("{}", { status: 404 });
    return Response.json(tx[1] === "transactions" ? { transactions: s.record.txs } : s.record.contract);
  }
  const acct = p.match(/^\/api\/v1\/accounts\/([^/]+)(\/tokens|\/allowances\/tokens)?$/);
  if (acct) {
    if (acct[2] === "/tokens") return Response.json({ tokens: s.associated ? [{ token_id: USDC, balance: 0 }] : [] });
    if (acct[2]) return Response.json({ allowances: [] });
    return Response.json({ account: acct[1], balance: { balance: s.hbar, tokens: [] }, key: keys[acct[1]] ?? null, max_automatic_token_associations: Number(s.auto),
      evm_address: acct[1] === "0.0.7001" ? `0x${agentKey.publicKey.toEvmAddress()}` : hedera.evmAddress(acct[1]) });
  }
  return Response.json({ transactions: [] });
};

// Submission is mocked: every transaction handed to the network is recorded and never sent.
const submitted = [];
let onSubmit = async () => ({ status: "SUCCESS" });
Transaction.prototype.execute = async function () {
  submitted.push(this);
  const receipt = await onSubmit(this);
  return { transactionId: this.transactionId, getReceipt: async () => receipt };
};

const owner = await store.ensureUser(db, "supabase:0501-owner");
const operator = await store.ensureUser(db, "supabase:0501-operator");
const viewer = await store.ensureUser(db, "supabase:0501-viewer");
const intruder = await store.ensureUser(db, "supabase:0501-intruder");
const prefixed = (m) => Buffer.from(`\x19Hedera Signed Message:\n${m.length}${m}`);
async function verifyWallet(accountId, key) {
  const c = await store.createWalletChallenge(db, owner, { network: "hedera-testnet", accountId, domain: "axiom.test" });
  await store.verifyWalletChallenge(db, owner, { challengeId: c.id, signature: Buffer.from(key.sign(prefixed(c.message))).toString("hex") }, async () => keys[accountId]);
}
await verifyWallet("0.0.7001", agentKey);
await verifyWallet("0.0.7002", edKey);
const policy = { ...DEFAULT_FINANCIAL_POLICY, allowedOperations: ["balance-read", "quote-discovery", "local-swap"], allowedNetworks: ["hedera"], maxIntelligenceBudgetUsdc: 2, maxCapitalExpenditureUsdc: 200 };
const ws = await store.createWorkspace(db, owner, { name: "Phase 05.01", environment: "testnet", settlementAccountId: "0.0.7001",
  settlementAsset: "USDC", displayCurrency: "USD", policy });
await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'operator'), ($1, $3, 'viewer')", [ws.id, operator, viewer]);
const agentWallet = await store.addWorkspaceWallet(db, owner, ws.id, { network: "hedera-testnet", address: "0.0.7001", role: "settlement" });
const edWallet = await store.addWorkspaceWallet(db, owner, ws.id, { network: "hedera-testnet", address: "0.0.7002", role: "funding" });
const other = await store.createWorkspace(db, intruder, { name: "Other", environment: "testnet", settlementAccountId: "0.0.7009", settlementAsset: "USDC",
  displayCurrency: "USD", policy });

let n = 0;
const objective = () => store.createObjective(db, owner, ws.id, {
  name: `Swap objective ${++n}`, destinationAccountId: "0.0.7001", asset: "USDC", targetAmount: 1, deadline: new Date(Date.now() + 3_600_000).toISOString(),
  constraints: { maxExecutionCostUsdc: 5, maxIntelligenceBudgetUsdc: 1, maxCapitalExpenditureUsdc: 100, maxSlippageBps: 100, minTreasuryReserveUsdc: 0,
    allowCrossChainFunding: false, requireHumanApproval: true, allowedFundingSources: ["hedera_local"], allowedFundingNetworks: ["hedera"],
    allowedFundingAssets: ["USDC", "HBAR"], executionRestrictions: "" },
});
const quote = async (extra = {}, user = owner, wallet = agentWallet) =>
  exec.quoteObjectiveSwap(db, user, ws.id, { objectiveId: extra.objectiveId ?? (await objective()).id, walletId: wallet.id, amountIn: "100000000", slippageBps: 50, ...extra });
const failedChecks = (r) => r.checks.filter((c) => !c.passed).map((c) => c.check);
const setPolicy = (changes) => store.createPolicyVersion(db, owner, ws.id, { ...policy, ...changes });
const allocation = async (executionId) => (await sql("select state, amount from capital_allocations where execution_id = $1", [executionId])).rows[0];
const evmOf = (id) => (id === "0.0.7001" ? `0x${agentKey.publicKey.toEvmAddress()}` : hedera.evmAddress(id));
/** A Mirror Node record of the swap as it would appear after consensus. */
function settle(intent, { result = "SUCCESS", received = intent.minOut, spent = intent.amountIn, fee = "36000000" } = {}) {
  s.record = {
    txs: [{ result, name: "CONTRACTCALL", entity_id: intent.router, nonce: "0", consensus_timestamp: `${Math.floor(Date.now() / 1000)}.000000001`, charged_tx_fee: fee,
      transfers: [{ account: intent.sender, amount: String(-(BigInt(result === "SUCCESS" ? spent : "0") + BigInt(fee))) }],
      token_transfers: result === "SUCCESS" ? [{ token_id: intent.outputAsset, account: intent.recipient, amount: received }] : [] }],
    contract: { contract_id: intent.router, from: evmOf(intent.sender), to: hedera.evmAddress(intent.router), amount: intent.payableTinybars, gas_used: "150000", result },
  };
}
const reset = () => Object.assign(s, { pool: true, shift: BigInt(0), hbar: 1_000_000_000, associated: true, auto: "0", simFail: false, record: null, recordMisses: 0, mirrorUp: true });

test("network mapping is strict and capabilities reflect live state", async () => {
  reset();
  assert.equal(hedera.hederaNet("hedera-testnet"), "testnet");
  assert.throws(() => hedera.hederaNet("unichain-sepolia"), /Not a Hedera network/);
  const caps = Object.fromEntries((await exec.hederaCapabilities("hedera-testnet")).map((c) => [c.id, c]));
  assert.equal(caps["saucerswap.v1.liquidity"].status, "available");
  assert.equal(caps["saucerswap.v1.swap_hbar_for_settlement_asset"].status, "configured");
  assert.equal(caps["saucerswap.v1.swap_hbar_for_settlement_asset"].mutation, true);
  assert.ok(Object.values(caps).filter((c) => c.mutation).length === 1, "only the swap mutates");
  const main = (await exec.hederaCapabilities("hedera-mainnet")).find((c) => c.mutation);
  assert.equal(main.status, "unsupported");
  s.pool = false;
  const none = Object.fromEntries((await exec.hederaCapabilities("hedera-testnet")).map((c) => [c.id, c.status]));
  assert.deepEqual([none["saucerswap.v1.liquidity"], none["saucerswap.v1.quote"], none["saucerswap.v1.swap_hbar_for_settlement_asset"]], ["unavailable", "unavailable", "unavailable"]);
  s.mirrorUp = false;
  assert.equal((await exec.hederaCapabilities("hedera-testnet")).find((c) => c.id === "hedera.account.inspect").status, "unavailable");
  reset();
});

test("the agent signer exists only for explicitly enabled testnet execution", () => {
  assert.equal(hedera.agentSigner().accountId, "0.0.7001");
  process.env.AXIOM_ENVIRONMENT = "mainnet";
  assert.equal(hedera.agentSigner(), null);
  delete process.env.AXIOM_ENVIRONMENT;
  process.env.HEDERA_AGENT_EXECUTION = "off";
  assert.equal(hedera.agentSigner(), null);
  process.env.HEDERA_AGENT_EXECUTION = "testnet";
});

test("Mirror Node integers keep full precision", async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"balance":123456789012345678901,"ratio":0.5}', { status: 200 });
  try {
    assert.deepEqual(await hedera.mirror("testnet", "/api/v1/x"), { balance: "123456789012345678901", ratio: 0.5 });
  } finally {
    globalThis.fetch = saved;
  }
});

test("quotes are BigInt-exact, bounded and validated", async () => {
  reset();
  const q = (x) => sauce.quoteSwap("testnet", { tokenOut: USDC, slippageBps: 50, sender: "0.0.7001", recipient: "0.0.7001", ...x });
  const { quote: a, calldata } = await q({ amountIn: "100000000" });
  const expected = out(BigInt(100_000_000));
  assert.equal(a.expectedOut, String(expected));
  assert.equal(a.minOut, String((expected * BigInt(9950)) / BigInt(10_000)));
  assert.equal(a.maxAmountIn, "100000000");
  assert.equal(a.verification, "on_chain_quote");
  assert.equal(a.simulation.status, "succeeded");
  assert.equal(a.estimatedGas, "154457");
  assert.equal(a.gasLimit, String((BigInt(154457) * BigInt(5)) / BigInt(4)));
  assert.equal(a.maxNetworkFee, String(BigInt(a.gasLimit) * BigInt(190) * BigInt(2)));
  assert.equal(Date.parse(a.expiresAt) - Date.parse(a.quotedAt), sauce.QUOTE_TTL_MS);
  const args = decodeFunctionData({ abi: ABI, data: calldata });
  assert.equal(args.functionName, "swapExactETHForTokens");
  assert.equal(args.args[0], BigInt(a.minOut));
  assert.equal(args.args[2].toLowerCase(), `0x${agentKey.publicKey.toEvmAddress()}`, "an alias account receives at its EVM alias, not its long-zero address");
  assert.deepEqual(args.args[1].map((x) => x.toLowerCase()), [hedera.evmAddress(WHBAR), hedera.evmAddress(USDC)]);

  const { quote: b } = await q({ amountOut: "3000" });
  assert.equal(b.mode, "exact_output");
  assert.equal(b.minOut, "3000");
  assert.equal(b.maxAmountIn, String((BigInt(b.amountIn) * BigInt(10_050) + BigInt(9_999)) / BigInt(10_000)));

  await assert.rejects(q({ amountIn: "1.5" }), /positive integer/);
  await assert.rejects(q({ amountIn: "1", amountOut: "1" }), /exactly one/);
  await assert.rejects(q({ amountIn: "100", slippageBps: 1001 }), /Slippage/);
  await assert.rejects(sauce.quoteSwap("testnet", { tokenOut: "0.0.9999", amountIn: "1", slippageBps: 0, sender: "0.0.7001", recipient: "0.0.7001" }), /settlement asset/);
  await assert.rejects(q({ amountIn: "1" }), /rounds to zero/);
  s.pool = false;
  await assert.rejects(q({ amountIn: "100000000" }), /No SaucerSwap V1 liquidity/);
  reset();
  s.simFail = true;
  assert.equal((await q({ amountIn: "100000000" })).quote.simulation.status, "failed");
  reset();
});

test("an executable quote is persisted as an unexecuted strategy and passes every check", async () => {
  reset();
  const r = await quote();
  assert.equal(r.eligible, true, JSON.stringify(failedChecks(r)));
  const row = (await sql("select category, verification, estimated_settlement from strategies where id = $1", [r.strategyId])).rows[0];
  assert.deepEqual([row.category, row.verification, String(row.estimated_settlement)], ["hedera_local", "passed", r.quote.minOut]);
  assert.equal((await sql("select count(*)::int as c from executions where strategy_id = $1", [r.strategyId])).rows[0].c, 0);
  assert.equal((await sql("select count(*)::int as c from agent_events where entity_id = $1 and event_type = 'swap_quoted'", [r.strategyId])).rows[0].c, 1);
});

test("deterministic policy checks reject unsafe swaps", async () => {
  reset();
  assert.ok(failedChecks(await quote({ slippageBps: 200 })).includes("slippage"));
  s.associated = false;
  assert.ok(failedChecks(await quote()).includes("recipient"), "unassociated recipient without auto-association");
  s.auto = "-1";
  assert.equal((await quote()).eligible, true, "unlimited auto-association can receive");
  reset();
  s.hbar = 100_000_000;
  assert.ok(failedChecks(await quote()).includes("balance"), "1 HBAR cannot cover input plus maximum fee");
  reset();
  s.simFail = true;
  assert.ok(failedChecks(await quote()).includes("quote_valid"));
  reset();
  const open = await objective();
  await setPolicy({ executionPaused: true });
  try {
    assert.ok(failedChecks(await quote({ objectiveId: open.id })).includes("emergency_pause"));
  } finally {
    await setPolicy({});
  }
  await setPolicy({ allowedOperations: ["balance-read", "quote-discovery"] });
  assert.ok(failedChecks(await quote()).includes("operations"));
  // Objectives are created first: tighter policies also (correctly) refuse new objectives that exceed them.
  const [o1, o2] = [await objective(), await objective()];
  await setPolicy({ maxPerOperationUsdc: 0.001 });
  assert.ok(failedChecks(await quote({ objectiveId: o1.id })).includes("per_operation"));
  await setPolicy({ maxExecutionCostUsdc: 0.000001 });
  assert.ok(failedChecks(await quote({ objectiveId: o2.id })).includes("network_fee"));
  await setPolicy({});
  assert.equal((await quote()).eligible, true);
});

test("membership and roles bound quoting and authorization", async () => {
  reset();
  await assert.rejects(quote({}, viewer), (e) => e.code === "forbidden");
  await assert.rejects(exec.quoteObjectiveSwap(db, intruder, ws.id, { objectiveId: (await objective()).id, walletId: agentWallet.id, amountIn: "1", slippageBps: 0 }),
    (e) => ["forbidden", "not_found"].includes(e.code));
  const r = await quote({}, operator);
  assert.equal(r.eligible, true);
  await assert.rejects(exec.authorizeSwap(db, operator, ws.id, r.strategyId, "agent"), (e) => e.code === "forbidden", "operators quote; approvers authorize");
  await assert.rejects(exec.authorizeSwap(db, intruder, other.id, r.strategyId, "agent"), (e) => e.code === "not_found", "no cross-workspace access");
  await assert.rejects(exec.authorizeSwap(db, owner, ws.id, r.strategyId, "sudo"), /agent or wallet/);
});

test("authorization rejects ineligible, expired, changed and foreign-signer intents", async () => {
  reset();
  const bad = await quote({ slippageBps: 200 });
  await assert.rejects(exec.authorizeSwap(db, owner, ws.id, bad.strategyId, "agent"), /slippage/);
  const stale = await quote();
  await sql(`update strategies set operations = jsonb_set(operations, '{0,quote,expiresAt}', to_jsonb('2020-01-01T00:00:00.000Z'::text)) where id = $1`, [stale.strategyId]);
  await assert.rejects(exec.authorizeSwap(db, owner, ws.id, stale.strategyId, "agent"), /quote_valid/);
  const changed = await quote();
  await sql("update objectives set target_amount = target_amount + 1 where id = (select objective_id from strategies where id = $1)", [changed.strategyId]);
  await assert.rejects(exec.authorizeSwap(db, owner, ws.id, changed.strategyId, "agent"), /objective_revision/);
  const foreign = await quote({}, owner, edWallet);
  assert.equal(foreign.eligible, true);
  await assert.rejects(exec.authorizeSwap(db, owner, ws.id, foreign.strategyId, "agent"), /agent_signer/, "the agent never signs for another account");
  assert.equal((await sql("select count(*)::int as c from authorizations where strategy_id = any($1)", [[bad.strategyId, stale.strategyId, changed.strategyId, foreign.strategyId]])).rows[0].c, 0);
});

test("authorized agent swap submits once, settles only on verified evidence and records observations", async () => {
  reset();
  const r = await quote();
  const auth = await exec.authorizeSwap(db, owner, ws.id, r.strategyId, "agent");
  assert.equal(auth.unsignedTransaction, null);
  const op = (await sql("select status, transaction_id, amount from execution_operations where execution_id = $1", [auth.executionId])).rows[0];
  assert.deepEqual([op.status, op.transaction_id], ["pending", auth.intent.transactionId], "transaction ID persisted before submission");
  assert.deepEqual(await allocation(auth.executionId), { state: "committed", amount: String(BigInt(r.quote.maxAmountIn) + BigInt(r.quote.maxNetworkFee)) });
  const authRow = (await sql("select reference, max_amount_usdc, approved_operations from authorizations where id = $1", [auth.authorizationId])).rows[0];
  assert.equal(authRow.reference, `intent:${auth.intentHash}`);
  await assert.rejects(exec.authorizeSwap(db, owner, ws.id, r.strategyId, "agent"), /already has an active/);

  const before = submitted.length;
  onSubmit = async (tx) => {
    settle(auth.intent, { received: r.quote.expectedOut });
    return { status: "SUCCESS", tx };
  };
  const view = await exec.executeSwap(db, operator, ws.id, auth.executionId);
  assert.equal(submitted.length, before + 1);
  const sent = submitted.at(-1);
  assert.equal(sent.transactionId.toString(), auth.intent.transactionId);
  assert.equal(sent.contractId.toString(), ROUTER);
  assert.equal(sent.payableAmount.toTinybars().toString(), r.quote.maxAmountIn);
  assert.ok(agentKey.publicKey.verifyTransaction(sent), "signed by the agent key");
  assert.equal(view.lifecycle, "confirmed");
  assert.equal(view.received, r.quote.expectedOut);
  assert.equal(view.fee, "36000000");
  assert.equal(view.explorerUrl, `https://hashscan.io/testnet/transaction/${hedera.mirrorTransactionId(auth.intent.transactionId)}`);
  assert.deepEqual(await allocation(auth.executionId), { state: "finalized", amount: String(BigInt(r.quote.amountIn) + BigInt(36_000_000)) });
  const obs = (await sql("select kind, source, verification, observed_amount from financial_observations where execution_id = $1 order by kind", [auth.executionId])).rows;
  assert.deepEqual(obs.map((o) => [o.kind, o.source, o.verification]), [["delivery_time", "mirror_node", "verified"], ["execution_cost", "mirror_node", "verified"],
    ["settlement_outcome", "mirror_node", "verified"]]);
  const audit = (await sql("select payload from audit_records where record_type = 'execution_result' and payload->>'executionId' = $1", [auth.executionId])).rows;
  assert.equal(audit[0].payload.outcome, "settled");

  // Idempotent: repeated execution requests observe the settled execution and never resubmit.
  const again = await Promise.all([exec.executeSwap(db, owner, ws.id, auth.executionId), exec.executeSwap(db, operator, ws.id, auth.executionId)]);
  assert.deepEqual(again.map((v) => v.lifecycle), ["confirmed", "confirmed"]);
  assert.equal(submitted.length, before + 1);
  await assert.rejects(exec.executeSwap(db, viewer, ws.id, auth.executionId), (e) => e.code === "forbidden");
  assert.equal((await exec.getExecution(db, viewer, ws.id, auth.executionId)).lifecycle, "confirmed", "members can read");
  await assert.rejects(exec.getExecution(db, intruder, other.id, auth.executionId), (e) => e.code === "not_found");
});

test("concurrent authorizations cannot spend the same HBAR twice", async () => {
  reset();
  s.hbar = 250_000_000; // covers one swap's input and maximum fee, not two
  const [a, b] = [await quote(), await quote()];
  assert.ok(a.eligible && b.eligible);
  const results = await Promise.allSettled([exec.authorizeSwap(db, owner, ws.id, a.strategyId, "agent"), exec.authorizeSwap(db, owner, ws.id, b.strategyId, "agent")]);
  assert.deepEqual(results.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  assert.match(results.find((x) => x.status === "rejected").reason.message, /balance|reserve|available/i);
  await sql("update authorizations set revoked_at = now() where id = $1", [results.find((x) => x.status === "fulfilled").value.authorizationId]);
});

test("revoked, expired, paused or moved swaps are cancelled before submission and release capital", async () => {
  reset();
  const before = submitted.length;
  const revoked = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "agent");
  await sql("update authorizations set revoked_at = now() where id = $1", [revoked.authorizationId]);
  assert.equal((await exec.executeSwap(db, operator, ws.id, revoked.executionId)).lifecycle, "cancelled_before_submission");
  assert.equal((await allocation(revoked.executionId)).state, "released");

  const expired = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "agent");
  await sql("alter table authorizations disable trigger authorizations_append_only");
  await sql("update authorizations set created_at = now() - interval '5 minutes', expires_at = now() - interval '1 second' where id = $1", [expired.authorizationId]);
  await sql("alter table authorizations enable trigger authorizations_append_only");
  assert.equal((await exec.getExecution(db, owner, ws.id, expired.executionId)).lifecycle, "cancelled_before_submission");
  assert.equal((await allocation(expired.executionId)).state, "released");

  const paused = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "agent");
  await setPolicy({ executionPaused: true });
  await assert.rejects(exec.executeSwap(db, owner, ws.id, paused.executionId), (e) => e.code === "forbidden");
  assert.equal((await exec.executeSwap(db, operator, ws.id, paused.executionId)).lifecycle, "cancelled_before_submission");
  await setPolicy({});

  const moved = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "agent");
  s.shift = BigInt(500_000); // the pool moves against the swap
  const view = await exec.executeSwap(db, operator, ws.id, moved.executionId);
  assert.equal(view.lifecycle, "cancelled_before_submission");
  assert.match(view.message, /Price moved/);
  assert.equal((await allocation(moved.executionId)).state, "released");
  assert.equal(submitted.length, before, "nothing reached the network");
  reset();
});

test("a tampered intent breaks the authorization binding", async () => {
  reset();
  const auth = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "agent");
  await assert.rejects(sql("update audit_records set payload = payload || jsonb_build_object('x', 1) where record_type = 'financial_authorization' and payload->>'authorizationId' = $1",
    [auth.authorizationId]), /append|immutable|not allowed|cannot/i);
  await sql("alter table audit_records disable trigger audit_records_append_only");
  await sql(`update audit_records set payload = jsonb_set(payload, '{intent,recipient}', '"0.0.6666"') where payload->>'authorizationId' = $1`, [auth.authorizationId]);
  await sql("alter table audit_records enable trigger audit_records_append_only");
  const before = submitted.length;
  await assert.rejects(exec.executeSwap(db, owner, ws.id, auth.executionId), /does not match the prepared intent/);
  assert.equal(submitted.length, before);
  await sql("update authorizations set revoked_at = now() where id = $1", [auth.authorizationId]);
});

test("network rejection, on-chain revert, unknown outcomes and unverified evidence are classified", async () => {
  reset();
  const before = submitted.length;
  const rejected = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "agent");
  onSubmit = async (tx) => {
    throw new PrecheckStatusError({ status: Status.InsufficientPayerBalance, transactionId: tx.transactionId, nodeId: tx.nodeAccountIds[0], contractFunctionResult: null });
  };
  const r1 = await exec.executeSwap(db, operator, ws.id, rejected.executionId);
  assert.equal(r1.lifecycle, "failed");
  assert.match(r1.message, /INSUFFICIENT_PAYER_BALANCE/);
  assert.equal((await allocation(rejected.executionId)).state, "released");

  const reverted = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "agent");
  onSubmit = async () => {
    settle(reverted.intent, { result: "CONTRACT_REVERT_EXECUTED", fee: "30000000" });
    return { status: "CONTRACT_REVERT_EXECUTED" };
  };
  const r2 = await exec.executeSwap(db, operator, ws.id, reverted.executionId);
  assert.deepEqual([r2.lifecycle, r2.fee, r2.received], ["failed", "30000000", null], "the network fee of a revert is recorded");
  assert.equal((await allocation(reverted.executionId)).state, "released");

  // Unknown outcome: the client errors after sending. The Mirror Node later shows the swap; it is reconciled, not resubmitted.
  const unknown = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "agent");
  onSubmit = async () => {
    settle(unknown.intent);
    s.recordMisses = 1;
    throw new Error("socket hang up");
  };
  const r3 = await exec.executeSwap(db, operator, ws.id, unknown.executionId);
  assert.equal(r3.lifecycle, "confirmed");
  assert.equal((await sql("select count(*)::int as c from agent_events where entity_id = $1 and event_type = 'swap_reconciliation_required'", [unknown.executionId])).rows[0].c, 1);

  // Settled on-chain but below the authorized minimum: never marked confirmed; capital stays held for reconciliation.
  const short = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "agent");
  onSubmit = async () => {
    settle(short.intent, { received: String(BigInt(short.intent.minOut) - BigInt(1)) });
    return { status: "SUCCESS" };
  };
  const r4 = await exec.executeSwap(db, operator, ws.id, short.executionId);
  assert.equal(r4.lifecycle, "reconciliation_required");
  assert.equal((await allocation(short.executionId)).state, "in_flight");
  assert.equal((await sql("select count(*)::int as c from financial_observations where execution_id = $1", [short.executionId])).rows[0].c, 0);

  // Never seen by the Mirror Node well after the validity window: it cannot reach consensus, so capital is released.
  const lost = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "agent");
  const realNow = exec.clock.now;
  onSubmit = async () => {
    s.record = null;
    exec.clock.now = () => realNow() + 5 * 60_000;
    throw new Error("timeout");
  };
  try {
    const r5 = await exec.executeSwap(db, operator, ws.id, lost.executionId);
    assert.equal(r5.lifecycle, "failed");
    assert.match(r5.message, /never reached consensus/);
  } finally {
    exec.clock.now = realNow;
  }
  assert.equal((await allocation(lost.executionId)).state, "released");
  assert.equal(submitted.length, before + 5, "each authorized swap was submitted exactly once");
  reset();
});

test("wallet mode: signed bytes must match the intent and carry the sender's ED25519 or ECDSA signature", async () => {
  reset();
  // ED25519 funding wallet: unsigned bytes round-trip through serialization and are verified against the Mirror Node key.
  const ed = await exec.authorizeSwap(db, owner, ws.id, (await quote({}, owner, edWallet)).strategyId, "wallet");
  const unsigned = Transaction.fromBytes(Buffer.from(ed.unsignedTransaction, "base64"));
  assert.equal(unsigned.transactionId.toString(), ed.intent.transactionId);
  const b64 = (tx) => Buffer.from(tx.toBytes()).toString("base64");
  const good = b64(await Transaction.fromBytes(Buffer.from(ed.unsignedTransaction, "base64")).sign(edKey));
  assert.ok(await exec.verifySignedTransaction(ed.intent, good));
  const wrongKey = b64(await Transaction.fromBytes(Buffer.from(ed.unsignedTransaction, "base64")).sign(PrivateKey.generateED25519()));
  await assert.rejects(exec.verifySignedTransaction(ed.intent, wrongKey), /not signed by the sender/);
  await assert.rejects(exec.verifySignedTransaction({ ...ed.intent, transactionId: TransactionId.generate("0.0.7002").toString() }, good), /does not match/);
  await assert.rejects(exec.verifySignedTransaction({ ...ed.intent, payableTinybars: "1" }, good), /does not match/);
  await assert.rejects(exec.verifySignedTransaction(ed.intent, "bm90IGEgdHJhbnNhY3Rpb24="), /could not be decoded|does not match/);
  await assert.rejects(exec.executeSwap(db, operator, ws.id, ed.executionId), /requires the signed transaction/);
  await sql("update authorizations set revoked_at = now() where id = $1", [ed.authorizationId]);

  // ECDSA settlement wallet signed in wallet mode, then submitted exactly as signed.
  const ec = await exec.authorizeSwap(db, owner, ws.id, (await quote()).strategyId, "wallet");
  const signed = b64(await Transaction.fromBytes(Buffer.from(ec.unsignedTransaction, "base64")).sign(agentKey));
  onSubmit = async () => {
    settle(ec.intent);
    return { status: "SUCCESS" };
  };
  const before = submitted.length;
  const view = await exec.executeSwap(db, operator, ws.id, ec.executionId, signed);
  assert.equal(view.lifecycle, "confirmed");
  assert.equal(submitted.length, before + 1);
  assert.ok(agentKey.publicKey.verifyTransaction(submitted.at(-1)));
});
