import "server-only";
import { ContractExecuteTransaction, PublicKey, Transaction } from "@hiero-ledger/sdk";
import { isAddress } from "viem";
import { isValidHederaAccountId } from "@/lib/networks";
import { objectiveRevision } from "@/lib/server/agent";
import { parseExactBaseUnits, sha256Hex } from "@/lib/server/contracts";
import {
  APPROVERS,
  StoreError,
  WRITERS,
  requireRole,
  requireUuid,
  toRecord,
  transaction,
  type Database,
  type Tx,
} from "@/lib/server/db";
import { AGENT_MAX_TINYBARS } from "@/lib/server/execution";
import { agentSigner } from "@/lib/server/hedera";
import { appendAuditInTx, canonicalJson, mirrorAccountKey, reserveInTx } from "@/lib/server/store";
import { rescaleDecimalsFloor, resolveAssetIdentity } from "@/lib/server/world-model-math";
import type {
  AuthorizationBindingSpec,
  CapitalReservationRequest,
  ExecutionPlanOperationRecord,
  ExecutionPlanRecord,
  PlanOperationKind,
  ScopedAuthorizationRecord,
  SubmissionAttemptRecord,
} from "@/types/execution";
import type {
  BaseUnits,
  FinancialEnvironment,
  FinancialPolicyRecord,
  NetworkId,
  ObjectiveRecord,
  WalletRecord,
} from "@/types/finance";
import type { AllowedExecutionNetwork } from "@/types/onboarding";

// Phase 08.02: Scoped authorization hash-binding, atomic capital reservation (including gas reserves),
// lifecycle state transitions, submission-time safety revalidation, and append-only attempt logging.
//
// SECURITY INVARIANT ON EXTERNAL CUSTODY:
// For browser-connected wallets ("wallet" mode), AXIOM verifies exact transaction bytes and signatures
// before server-mediated submission or tracking, but direct user broadcasts via an external wallet
// extension outside server custody cannot be technically prevented by the application and ALWAYS
// require independent Mirror Node / RPC settlement reconciliation.

type Row = Record<string, unknown>;
type CheckResult = { check: string; passed: boolean; detail: string };

const ZERO = BigInt(0);
const DEFAULT_AUTH_EXPIRY_SECONDS = 300;
const SNAPSHOT_MAX_AGE_INTERVAL = "5 minutes";
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

const LIVE_OBJECTIVE_STATUSES = new Set([
  "created",
  "investigating",
  "planning",
  "verifying",
  "awaiting_authorization",
  "executing",
  "recovering",
]);
const AUTHORIZABLE_PLAN_STATUSES = new Set(["planned", "awaiting_authorization"]);
const ACTIVE_PLAN_STATUSES = new Set([
  "planned",
  "awaiting_authorization",
  "authorized",
  "executing",
  "recovering",
]);
const BLOCKED_OP_STATUSES = new Set([
  "submitting",
  "submitted",
  "confirming",
  "confirmed",
  "reconciliation_required",
  "failed",
  "cancelled",
]);
const UNSUBMITTED_OP_STATUSES = new Set([
  "planned",
  "awaiting_authorization",
  "authorized",
  "reserved",
  "ready",
  "blocked",
  "cancelled",
]);
const SUBMISSION_OUTCOMES = new Set<SubmissionAttemptRecord["outcome"]>([
  "precheck_rejected",
  "submitted",
  "confirmed",
  "reverted",
  "timeout_uncertain",
  "cancelled_before_submit",
  "duplicate_blocked",
]);

const ALLOWED_ALLOCATION_EDGES: Record<"reserved" | "committed" | "in_flight", ReadonlySet<string>> = {
  reserved: new Set(["committed", "released"]),
  committed: new Set(["in_flight", "released"]),
  in_flight: new Set(["finalized", "released"]),
};

const GAS_RESERVE_FIELD_KEYS = [
  "gasReserveAmount",
  "gasReserve",
  "gasReserveTinybars",
  "gasReserveWei",
  "maxNetworkFee",
  "maxTransactionFee",
  "nativeFeeWei",
  "maxFeeNative",
  "feeAmount",
] as const;

const CONTRACT_FIELD_KEYS = ["router", "contract", "contractId", "contractAddress", "oft"] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const normalizeAssetId = (assetId: string): string => {
  const clean = assetId.trim();
  return /^0x/i.test(clean) ? clean.toLowerCase() : clean;
};

const nativeGasAsset = (network: NetworkId): string =>
  network.startsWith("hedera-") ? "HBAR" : "ETH";

const networkFamily = (network: NetworkId): AllowedExecutionNetwork =>
  network.startsWith("hedera-") ? "hedera" : "unichain";

function normalizeAddressForNetwork(network: NetworkId, raw: string, label = "address"): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new StoreError("invalid", `${label} is required.`);
  if (network.startsWith("hedera-")) {
    if (isValidHederaAccountId(trimmed)) return trimmed;
    if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) return trimmed.toLowerCase();
    throw new StoreError("invalid", `${label} must be a valid Hedera ID (0.0.x) or 0x EVM address.`);
  }
  if (!isAddress(trimmed, { strict: false })) {
    throw new StoreError("invalid", `${label} must be a valid 0x EVM address.`);
  }
  return trimmed.toLowerCase();
}

function normalizeContractOrId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new StoreError("invalid", "Contract identifier cannot be empty.");
  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) return trimmed.toLowerCase();
  if (isValidHederaAccountId(trimmed)) return trimmed;
  throw new StoreError("invalid", `Invalid contract identifier: ${trimmed}`);
}

function normalizeAddressLoose(raw: string): string {
  const trimmed = raw.trim();
  return /^0x[0-9a-fA-F]{40}$/.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function tryBaseUnits(raw: unknown): BaseUnits | null {
  if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "bigint") return null;
  const s = String(raw).trim();
  return /^\d+$/.test(s) ? BigInt(s).toString() : null;
}

function isUsdStablecoin(network: NetworkId, assetId: string): { isStable: boolean; decimals: number } {
  try {
    const id = resolveAssetIdentity(network, assetId);
    const sym = id.symbol.toUpperCase();
    if (sym === "USDC" || sym === "USDT0" || sym === "USDT") {
      return { isStable: true, decimals: id.decimals };
    }
  } catch {
    // Unknown token: never assume USD parity.
  }
  return { isStable: false, decimals: 6 };
}

function extractGasReserveSpec(op: ExecutionPlanOperationRecord): { assetId: string; amount: BaseUnits } | null {
  const sources = [op.expectedEffects, op.settlementVerification];
  for (const src of sources) {
    if (!isRecord(src)) continue;
    for (const key of GAS_RESERVE_FIELD_KEYS) {
      const amt = tryBaseUnits(src[key]);
      if (amt !== null && BigInt(amt) > ZERO) {
        const rawAsset =
          (typeof src.gasAssetId === "string" && src.gasAssetId.trim()) ||
          (typeof src.feeAssetId === "string" && src.feeAssetId.trim()) ||
          nativeGasAsset(op.network);
        return { assetId: normalizeAssetId(rawAsset), amount: amt };
      }
    }
  }
  return null;
}

function extractDeclaredContract(op: ExecutionPlanOperationRecord): string | null {
  for (const src of [op.expectedEffects, op.settlementVerification]) {
    if (!isRecord(src)) continue;
    for (const key of CONTRACT_FIELD_KEYS) {
      const val = src[key];
      if (typeof val === "string" && val.trim()) {
        return normalizeAddressLoose(val);
      }
    }
    if (op.kind === "allowance-approval" && typeof src.spender === "string" && src.spender.trim()) {
      return normalizeAddressLoose(src.spender);
    }
  }
  return null;
}

function extractDeclaredRecipient(op: ExecutionPlanOperationRecord): string | null {
  for (const src of [op.expectedEffects, op.settlementVerification]) {
    if (!isRecord(src)) continue;
    for (const key of ["recipient", "destinationAccountId", "destinationAddress"]) {
      const val = src[key];
      if (typeof val === "string" && val.trim()) {
        return normalizeAddressLoose(val);
      }
    }
  }
  return null;
}

function extractQuoteExpiryIso(op: ExecutionPlanOperationRecord): string | null {
  for (const src of [op.expectedEffects, op.settlementVerification]) {
    if (!isRecord(src)) continue;
    for (const key of ["quoteExpiresAt", "expiresAt"]) {
      if (typeof src[key] === "string" && src[key].trim()) {
        return src[key].trim();
      }
    }
  }
  return null;
}

function isPlanOperationAllowedByPolicy(
  kind: PlanOperationKind,
  network: NetworkId,
  policy: FinancialPolicyRecord
): { ok: boolean; reason: string } {
  const family = networkFamily(network);
  if (!policy.allowedNetworks.includes(family)) {
    return { ok: false, reason: `Network family '${family}' (${network}) is disallowed by policy.` };
  }
  const ops = policy.allowedOperations as string[];
  if (kind === "local-swap" || kind === "saucerswap-v2-swap") {
    if (family !== "hedera") return { ok: false, reason: `${kind} is only valid on Hedera.` };
    return ops.includes("local-swap")
      ? { ok: true, reason: "Policy permits local Hedera swaps." }
      : { ok: false, reason: "Operation 'local-swap' is disallowed by policy." };
  }
  if (kind === "settlement-transfer") {
    return ops.includes("settlement-transfer")
      ? { ok: true, reason: "Policy permits settlement transfers." }
      : { ok: false, reason: "Operation 'settlement-transfer' is disallowed by policy." };
  }
  if (kind === "cross-chain-transfer") {
    if (!ops.includes("cross-chain-transfer")) {
      return { ok: false, reason: "Operation 'cross-chain-transfer' is disallowed by policy." };
    }
    if (policy.permissions?.allowCrossChainFunding === false) {
      return { ok: false, reason: "Cross-chain funding is disabled by policy permissions." };
    }
    return { ok: true, reason: "Policy permits cross-chain transfers." };
  }
  if (kind === "uniswap-swap") {
    if (family !== "unichain") return { ok: false, reason: "uniswap-swap is only valid on Unichain." };
    if (policy.permissions?.allowUniswapSourcing === false) {
      return { ok: false, reason: "Uniswap sourcing is disabled by policy permissions." };
    }
    if (!ops.includes("local-swap") && !ops.includes("cross-chain-transfer") && !ops.includes("uniswap-swap")) {
      return { ok: false, reason: "Policy does not permit Uniswap swaps." };
    }
    return { ok: true, reason: "Policy permits Unichain Uniswap swaps." };
  }
  if (kind === "evidence-purchase") {
    if (!ops.includes("evidence-purchase")) {
      return { ok: false, reason: "Operation 'evidence-purchase' is disallowed by policy." };
    }
    if (policy.permissions?.paidEvidencePaused === true || policy.permissions?.allowX402Evidence === false) {
      return { ok: false, reason: "Paid evidence purchases are paused or disabled by policy." };
    }
    return { ok: true, reason: "Policy permits evidence purchases." };
  }
  if (kind === "hcs-anchor") {
    return ops.includes("audit-anchor") || ops.includes("balance-read")
      ? { ok: true, reason: "Policy permits audit anchoring." }
      : { ok: false, reason: "Policy does not permit audit anchoring." };
  }
  return { ok: true, reason: `Auxiliary operation '${kind}' permitted on allowed network '${family}'.` };
}

function computeBindingIntentHash(binding: AuthorizationBindingSpec): string {
  return sha256Hex(canonicalJson(binding));
}

function computePlanMinOutputAmount(
  objective: ObjectiveRecord,
  operations: ExecutionPlanOperationRecord[]
): BaseUnits {
  const targetAsset = normalizeAssetId(objective.assetId);
  const withMin = operations.filter((op) => op.minOutputAmount !== null);
  if (withMin.length === 0) return "0";
  const settlementProducers = withMin.filter(
    (op) => op.outputAssetId !== null && normalizeAssetId(op.outputAssetId) === targetAsset
  );
  const candidates = settlementProducers.length > 0 ? settlementProducers : withMin;
  const dependedOnByCandidate = new Set<string>();
  for (const op of candidates) {
    for (const dep of op.dependsOnKeys) dependedOnByCandidate.add(dep);
  }
  const terminal = candidates.filter((op) => !dependedOnByCandidate.has(op.operationKey));
  const finalSet = terminal.length > 0 ? terminal : candidates;
  return finalSet
    .reduce((acc, op) => acc + BigInt(parseExactBaseUnits(op.minOutputAmount!, "minOutputAmount", true)), ZERO)
    .toString();
}

function computePlanMaxInputAmount(operations: ExecutionPlanOperationRecord[]): BaseUnits {
  const perAssetTotals = new Map<string, bigint>();
  for (const op of operations) {
    const amt = BigInt(parseExactBaseUnits(op.inputAmount, "inputAmount", true));
    if (amt === ZERO) continue;
    const key = `${op.network}::${normalizeAssetId(op.inputAssetId)}`;
    perAssetTotals.set(key, (perAssetTotals.get(key) ?? ZERO) + amt);
  }
  let maxTotal = ZERO;
  for (const total of perAssetTotals.values()) {
    if (total > maxTotal) maxTotal = total;
  }
  return maxTotal.toString();
}

function estimatePlanMaxAmountUsdc(
  objective: ObjectiveRecord,
  plan: ExecutionPlanRecord,
  operations: ExecutionPlanOperationRecord[],
  decisionPayload: Row | null,
  maxTotalFeesUsdc: BaseUnits
): { totalUsdc: BaseUnits; perOpUsdc: BaseUnits[] } {
  const perOpUsdc: BaseUnits[] = [];
  let sumUsdcOps = ZERO;
  let hasCapitalInputOp = false;
  let hasUnpricedCapitalOp = false;

  for (const op of operations) {
    const opInputAmt = BigInt(parseExactBaseUnits(op.inputAmount, "inputAmount", true));
    const reqCap = tryBaseUnits(op.expectedEffects?.requiredCapitalBaseUnits);
    const isCapitalOp = opInputAmt > ZERO || (reqCap !== null && BigInt(reqCap) > ZERO);
    if (isCapitalOp) hasCapitalInputOp = true;

    let opUsdc = tryBaseUnits(op.expectedEffects?.amountUsdc ?? op.expectedEffects?.usdcValue);
    if (opUsdc === null) {
      const inStable = isUsdStablecoin(op.network, op.inputAssetId);
      if (inStable.isStable) {
        opUsdc = rescaleDecimalsFloor(
          opInputAmt.toString(),
          inStable.decimals,
          6
        );
      } else if (op.outputAssetId) {
        const outStable = isUsdStablecoin(op.network, op.outputAssetId);
        const outAmt = op.expectedOutputAmount ?? op.minOutputAmount;
        if (outStable.isStable && outAmt !== null) {
          opUsdc = rescaleDecimalsFloor(parseExactBaseUnits(outAmt, "outputAmount", true), outStable.decimals, 6);
        }
      }
    }
    if (opUsdc === null && isCapitalOp) {
      hasUnpricedCapitalOp = true;
    }
    const feeUsdc = BigInt(parseExactBaseUnits(op.maxFeeUsdc, "maxFeeUsdc", true));
    const totalForOp = (opUsdc ? BigInt(opUsdc) : ZERO) + feeUsdc;
    perOpUsdc.push(totalForOp.toString());
    if (opUsdc !== null) sumUsdcOps += BigInt(opUsdc);
  }

  const fromPlanPayload = tryBaseUnits(plan.payload?.maxAmountUsdc ?? plan.payload?.requiredCapitalUsdc);
  if (fromPlanPayload !== null && (!hasCapitalInputOp || BigInt(fromPlanPayload) > ZERO)) {
    return { totalUsdc: fromPlanPayload, perOpUsdc };
  }
  const debateProof = isRecord(decisionPayload?.debateAndProof) ? decisionPayload.debateAndProof : null;
  const primaryVer = isRecord(debateProof?.primaryVerification) ? debateProof.primaryVerification : null;
  const totals = isRecord(primaryVer?.recalculatedTotals) ? primaryVer.recalculatedTotals : null;
  const fromDecision = tryBaseUnits(totals?.requiredCapitalUsdc);
  if (fromDecision !== null && (!hasCapitalInputOp || BigInt(fromDecision) > ZERO)) {
    return { totalUsdc: fromDecision, perOpUsdc };
  }
  if (!hasUnpricedCapitalOp && sumUsdcOps > ZERO) {
    return { totalUsdc: (sumUsdcOps + BigInt(maxTotalFeesUsdc)).toString(), perOpUsdc };
  }
  const objStable = isUsdStablecoin(objective.network, objective.assetId);
  if (objStable.isStable && !hasUnpricedCapitalOp) {
    const shortfall = rescaleDecimalsFloor(
      parseExactBaseUnits(plan.remainingShortfall, "remainingShortfall", true),
      objStable.decimals,
      6
    );
    return { totalUsdc: (BigInt(shortfall) + BigInt(maxTotalFeesUsdc)).toString(), perOpUsdc };
  }
  if (!hasCapitalInputOp && !hasUnpricedCapitalOp) {
    return { totalUsdc: maxTotalFeesUsdc, perOpUsdc };
  }
  throw new StoreError(
    "conflict",
    "Cannot estimate USD/USDC capital spend for unpriced non-stablecoin operations without verified amountUsdc or decision valuation."
  );
}

async function computeWorkspaceDailyUsedUsdcInTx(tx: Tx, workspaceId: string): Promise<bigint> {
  const authDailyRow = (
    await tx.query<{ used: string }>(
      `select coalesce(sum(max_amount_usdc), 0)::text as used
       from authorizations
       where workspace_id = $1 and revoked_at is null and created_at > now() - interval '24 hours'`,
      [workspaceId]
    )
  ).rows[0];
  let totalUsdc = BigInt(authDailyRow?.used ?? "0");

  const x402DailyRow = (
    await tx.query<{ used: string }>(
      `select coalesce(sum(xp.amount), 0)::text as used
       from x402_payments xp
       where xp.workspace_id = $1
         and xp.status in ('settling', 'settled', 'uncertain')
         and xp.amount is not null
         and (xp.updated_at > now() - interval '24 hours' or xp.created_at > now() - interval '24 hours')
         and (
           xp.authorization_id is null
           or not exists (
             select 1 from authorizations a
             where a.id = xp.authorization_id
               and a.workspace_id = $1
               and a.revoked_at is null
               and a.created_at > now() - interval '24 hours'
           )
         )`,
      [workspaceId]
    )
  ).rows[0];
  totalUsdc += BigInt(x402DailyRow?.used ?? "0");

  const { rows: xchainRows } = await tx.query<{
    source_network: string;
    destination_network: string;
    source_token: string;
    destination_token: string;
    amount_in: string;
    min_amount_out: string;
    quote_payload: unknown;
  }>(
    `select t.source_network, t.destination_network, t.source_token, t.destination_token,
            t.amount_in::text as amount_in, t.min_amount_out::text as min_amount_out, t.quote_payload
     from cross_chain_transfers t
     where t.workspace_id = $1
       and t.status not in ('failed', 'cancelled')
       and (t.updated_at > now() - interval '24 hours' or t.created_at > now() - interval '24 hours')
       and not exists (
         select 1
         from executions x
         join authorizations a on a.id = x.authorization_id
         where x.id = t.execution_id
           and a.workspace_id = $1
           and a.revoked_at is null
           and a.created_at > now() - interval '24 hours'
       )
       and not exists (
         select 1
         from execution_plan_operations o
         join authorizations a on a.id = o.authorization_id
         where (o.id = t.operation_id or o.cross_chain_transfer_id = t.id)
           and o.workspace_id = $1
           and a.workspace_id = $1
           and a.revoked_at is null
           and a.created_at > now() - interval '24 hours'
       )
       and not exists (
         select 1
         from execution_plan_operations o
         join authorizations a on a.plan_id = o.plan_id
         where (o.id = t.operation_id or o.cross_chain_transfer_id = t.id)
           and o.workspace_id = $1
           and a.workspace_id = $1
           and a.revoked_at is null
           and a.created_at > now() - interval '24 hours'
       )`,
    [workspaceId]
  );

  for (const row of xchainRows) {
    const qp = isRecord(row.quote_payload) ? row.quote_payload : null;
    const fromQuote = tryBaseUnits(qp?.amountUsdc ?? qp?.usdcValue);
    if (fromQuote !== null) {
      totalUsdc += BigInt(fromQuote);
      continue;
    }
    const srcStable = isUsdStablecoin(row.source_network as NetworkId, row.source_token);
    if (srcStable.isStable) {
      totalUsdc += BigInt(rescaleDecimalsFloor(row.amount_in, srcStable.decimals, 6));
      continue;
    }
    const dstStable = isUsdStablecoin(row.destination_network as NetworkId, row.destination_token);
    if (dstStable.isStable) {
      totalUsdc += BigInt(rescaleDecimalsFloor(row.min_amount_out, dstStable.decimals, 6));
      continue;
    }
    const symUpper = row.source_token.trim().toUpperCase();
    if (symUpper === "USDC" || symUpper === "USDT" || symUpper === "USDT0") {
      totalUsdc += BigInt(rescaleDecimalsFloor(row.amount_in, 6, 6));
    }
  }

  return totalUsdc;
}

/**
 * Fail-closed guard for mainnet networks and mainnet environments while Phase 08
 * credential custody and scheduler security controls remain gated.
 */
export function assertMainnetExecutionDisabled(network: NetworkId, environment: FinancialEnvironment): void {
  if (network === "hedera-mainnet" || network === "unichain-mainnet" || environment === "mainnet") {
    throw new StoreError(
      "forbidden",
      "Mainnet execution is disabled while credential custody and scheduler security gates remain restricted."
    );
  }
}

/**
 * Builds a deterministic, hash-bindable AuthorizationBindingSpec spanning objective, decision,
 * strategy, world model, execution plan, operations, policy version, allowlists, and expiry.
 */
export function buildScopedAuthorizationBinding(input: {
  workspaceId: string;
  objective: ObjectiveRecord;
  decisionId: string;
  strategyId: string;
  strategyRevision: string;
  worldRevisionHash: string;
  plan: ExecutionPlanRecord;
  operations: ExecutionPlanOperationRecord[];
  policy: FinancialPolicyRecord;
  mode: "agent" | "wallet";
  signerAccount: string;
  approvedContracts: string[];
  recipient: string;
  slippageBps: number;
  expirySeconds?: number;
}): AuthorizationBindingSpec {
  const workspaceId = requireUuid(input.workspaceId, "workspace");
  const decisionId = requireUuid(input.decisionId, "decision");
  const strategyId = requireUuid(input.strategyId, "strategy");
  if (input.plan.workspaceId !== workspaceId || input.objective.workspaceId !== workspaceId || input.policy.workspaceId !== workspaceId) {
    throw new StoreError("invalid", "Authorization inputs must belong to the same workspace.");
  }
  if (!SHA256_HEX_RE.test(input.worldRevisionHash)) {
    throw new StoreError("invalid", "worldRevisionHash must be a 64-character sha256 hex digest.");
  }
  if (!input.strategyRevision.trim()) {
    throw new StoreError("invalid", "strategyRevision is required.");
  }
  if (!Array.isArray(input.operations) || input.operations.length === 0) {
    throw new StoreError("invalid", "At least one operation is required to build a scoped authorization.");
  }
  if (input.mode !== "agent" && input.mode !== "wallet") {
    throw new StoreError("invalid", "Execution mode must be 'agent' or 'wallet'.");
  }
  if (!Number.isInteger(input.slippageBps) || input.slippageBps < 0 || input.slippageBps > 10_000) {
    throw new StoreError("invalid", "slippageBps must be an integer between 0 and 10000.");
  }
  if (input.expirySeconds !== undefined && (!Number.isFinite(input.expirySeconds) || input.expirySeconds <= 0)) {
    throw new StoreError("invalid", "expirySeconds must be a positive number.");
  }

  for (const op of input.operations) {
    if (op.workspaceId !== workspaceId || op.planId !== input.plan.id) {
      throw new StoreError("invalid", "Every operation in the binding must belong to the target plan and workspace.");
    }
  }

  const expiryMs = Math.max(10, Math.ceil((input.expirySeconds ?? DEFAULT_AUTH_EXPIRY_SECONDS) * 1000));
  const nowMs = Date.now();
  const planExpiryMs = Date.parse(input.plan.expiresAt);
  const objDeadlineMs = Date.parse(input.objective.deadline);
  const boundExpiryMs = Math.min(
    nowMs + expiryMs,
    Number.isNaN(planExpiryMs) ? nowMs + expiryMs : planExpiryMs,
    Number.isNaN(objDeadlineMs) ? nowMs + expiryMs : objDeadlineMs
  );
  if (boundExpiryMs <= nowMs) {
    throw new StoreError("conflict", "Cannot authorize an already expired plan or past-deadline objective.");
  }

  const approvedOperations = uniqueSorted(input.operations.map((op) => op.kind)) as PlanOperationKind[];
  const approvedNetworks = uniqueSorted(input.operations.map((op) => op.network)) as NetworkId[];
  const rawAssets: string[] = [];
  for (const op of input.operations) {
    rawAssets.push(normalizeAssetId(op.inputAssetId));
    if (op.outputAssetId) rawAssets.push(normalizeAssetId(op.outputAssetId));
  }
  const approvedAssets = uniqueSorted(rawAssets);
  const approvedContracts = uniqueSorted(input.approvedContracts.map(normalizeContractOrId));

  const maxTotalFeesUsdc = input.operations
    .reduce((sum, op) => sum + BigInt(parseExactBaseUnits(op.maxFeeUsdc, "maxFeeUsdc", true)), ZERO)
    .toString();

  const intelPolicyCap = BigInt(parseExactBaseUnits(input.policy.maxIntelligenceBudgetUsdc, "maxIntelligenceBudgetUsdc", true));
  const intelObjCap = BigInt(parseExactBaseUnits(input.objective.maxIntelligenceBudgetUsdc, "maxIntelligenceBudgetUsdc", true));
  const intelCap = intelPolicyCap < intelObjCap ? intelPolicyCap : intelObjCap;
  const payloadIntel = tryBaseUnits(input.plan.payload?.intelligenceBudgetUsdc);
  const intelligenceBudgetUsdc =
    payloadIntel !== null && BigInt(payloadIntel) <= intelCap ? payloadIntel : intelCap.toString();

  const recoveryBudgetUsdc = parseExactBaseUnits(
    input.plan.recoveryBudgetRemainingUsdc,
    "recoveryBudgetRemainingUsdc",
    true
  );

  return {
    workspaceId,
    objectiveId: input.objective.id,
    objectiveRevision: objectiveRevision(input.objective),
    decisionId,
    strategyId,
    strategyRevision: input.strategyRevision,
    worldRevisionHash: input.worldRevisionHash,
    planId: input.plan.id,
    policyId: input.policy.id,
    policyVersion: input.policy.version,
    approvedOperations,
    approvedNetworks,
    approvedAssets,
    approvedContracts,
    recipient: normalizeAddressForNetwork(input.objective.network, input.recipient, "recipient"),
    maxInputAmount: computePlanMaxInputAmount(input.operations),
    minOutputAmount: computePlanMinOutputAmount(input.objective, input.operations),
    maxTotalFeesUsdc,
    intelligenceBudgetUsdc,
    recoveryBudgetUsdc,
    slippageBps: input.slippageBps,
    mode: input.mode,
    signerAccount: normalizeAddressLoose(input.signerAccount),
    expiresAt: new Date(boundExpiryMs).toISOString(),
  };
}

/**
 * Releases capital reservations for unsubmitted expired or revoked authorizations inside a transaction.
 * Never releases capital if any operation has been submitted or has an uncertain/in-flight outcome.
 */
async function releaseExpiredOrRevokedInTx(tx: Tx, workspaceId: string): Promise<void> {
  const { rows: expiredAuths } = await tx.query<{
    id: string;
    plan_id: string | null;
    scope_payload: Row;
  }>(
    `select id, plan_id, scope_payload
     from authorizations
     where workspace_id = $1
       and (expires_at <= now() or revoked_at is not null)
       and plan_id is not null`,
    [workspaceId]
  );

  for (const auth of expiredAuths) {
    if (!auth.plan_id) continue;
    const { rows: ops } = await tx.query<{
      id: string;
      status: string;
      submission_count: number;
      allocation_id: string | null;
    }>(
      `select id, status, submission_count, allocation_id
       from execution_plan_operations
       where workspace_id = $1 and plan_id = $2`,
      [workspaceId, auth.plan_id]
    );
    const hasSubmittedOp = ops.some(
      (op) => op.submission_count > 0 || !UNSUBMITTED_OP_STATUSES.has(op.status)
    );
    if (hasSubmittedOp) continue;

    const { rows: legacySubmitted } = await tx.query<{ id: string }>(
      `select eo.id
       from executions x
       join execution_operations eo on eo.execution_id = x.id
       where x.workspace_id = $1 and x.authorization_id = $2 and eo.status in ('submitted', 'confirmed')
       limit 1`,
      [workspaceId, auth.id]
    );
    if (legacySubmitted[0]) continue;

    const allocIds = new Set<string>();
    for (const op of ops) {
      if (op.allocation_id) allocIds.add(op.allocation_id);
    }
    const payloadAllocIds = Array.isArray(auth.scope_payload?.allocationIds)
      ? (auth.scope_payload.allocationIds as unknown[]).filter((v): v is string => typeof v === "string")
      : [];
    for (const id of payloadAllocIds) allocIds.add(id);

    if (allocIds.size > 0) {
      await tx.query(
        `update capital_allocations
         set state = 'released', updated_at = now()
         where workspace_id = $1 and id = any($2::uuid[]) and state in ('reserved', 'committed')`,
        [workspaceId, Array.from(allocIds)]
      );
    }

    await tx.query(
      `update execution_plan_operations
       set status = 'cancelled', updated_at = now()
       where workspace_id = $1 and plan_id = $2 and status in ('planned', 'awaiting_authorization', 'authorized', 'reserved', 'ready')
         and submission_count = 0`,
      [workspaceId, auth.plan_id]
    );
    await tx.query(
      `update execution_plans
       set status = 'cancelled', pause_reason = coalesce(pause_reason, 'Authorization expired or revoked before submission.'), updated_at = now()
       where workspace_id = $1 and id = $2 and status in ('planned', 'awaiting_authorization', 'authorized')`,
      [workspaceId, auth.plan_id]
    );
  }
}

async function resolveOperationWalletsInTx(
  tx: Tx,
  workspaceId: string,
  operations: ExecutionPlanOperationRecord[],
  mode: "agent" | "wallet",
  inputWalletId?: string,
  inputSignerAccount?: string
): Promise<{
  walletsByOpId: Map<string, WalletRecord>;
  primaryWallet: WalletRecord;
  signerAccount: string;
}> {
  const walletCache = new Map<string, WalletRecord>();
  const loadWalletById = async (id: string): Promise<WalletRecord> => {
    const validId = requireUuid(id, "wallet");
    const cached = walletCache.get(validId);
    if (cached) return cached;
    const { rows } = await tx.query<Row>(
      `select * from wallets
       where workspace_id = $1 and id = $2 and disabled_at is null and role in ('settlement', 'funding')
       for update`,
      [workspaceId, validId]
    );
    if (!rows[0]) {
      throw new StoreError("not_found", "Active funding or settlement wallet not found in this workspace.");
    }
    const record = toRecord<WalletRecord>(rows[0]);
    if (!record.ownershipVerifiedAt) {
      throw new StoreError("forbidden", "Wallet ownership must be verified before authorization.");
    }
    walletCache.set(validId, record);
    return record;
  };

  let explicitWallet: WalletRecord | null = null;
  if (inputWalletId !== undefined) {
    explicitWallet = await loadWalletById(inputWalletId);
  }

  const agent = mode === "agent" ? agentSigner() : null;
  if (mode === "agent") {
    if (!agent) {
      throw new StoreError(
        "conflict",
        "Dedicated testnet agent signer is not configured; cannot authorize agent execution."
      );
    }
    if (inputSignerAccount && inputSignerAccount.trim() !== agent.accountId) {
      throw new StoreError(
        "forbidden",
        "Agent mode signerAccount must match the configured dedicated testnet agent account."
      );
    }
  }

  const walletsByOpId = new Map<string, WalletRecord>();
  for (const op of operations) {
    if (mode === "agent" && op.network !== "hedera-testnet") {
      throw new StoreError("forbidden", "Agent mode is restricted exclusively to hedera-testnet.");
    }
    let resolved: WalletRecord | null = null;
    if (explicitWallet && explicitWallet.network === op.network) {
      resolved = explicitWallet;
    } else if (mode === "agent" && op.network === "hedera-testnet") {
      const { rows } = await tx.query<Row>(
        `select * from wallets
         where workspace_id = $1
           and network = $2
           and disabled_at is null
           and role in ('settlement', 'funding')
           and ownership_verified_at is not null
           and address = $3
         limit 1
         for update`,
        [workspaceId, op.network, agent!.accountId]
      );
      if (rows[0]) {
        resolved = toRecord<WalletRecord>(rows[0]);
        walletCache.set(resolved.id, resolved);
      } else if (op.walletId) {
        resolved = await loadWalletById(op.walletId);
      }
    } else if (op.walletId) {
      resolved = await loadWalletById(op.walletId);
    } else {
      const targetAddr =
        mode === "agent"
          ? agent!.accountId
          : inputSignerAccount
            ? normalizeAddressLoose(inputSignerAccount)
            : null;
      const { rows } = await tx.query<Row>(
        `select * from wallets
         where workspace_id = $1
           and network = $2
           and disabled_at is null
           and role in ('settlement', 'funding')
           and ownership_verified_at is not null
           and ($3::text is null or address = $3)
         order by case when role = 'funding' then 0 else 1 end, created_at asc
         limit 1
         for update`,
        [workspaceId, op.network, targetAddr]
      );
      if (rows[0]) {
        resolved = toRecord<WalletRecord>(rows[0]);
        walletCache.set(resolved.id, resolved);
      }
    }
    if (!resolved) {
      throw new StoreError(
        "forbidden",
        `No verified active funding or settlement wallet found on ${op.network} for operation ${op.operationKey}.`
      );
    }
    if (resolved.network !== op.network) {
      throw new StoreError("invalid", `Wallet network ${resolved.network} does not match operation network ${op.network}.`);
    }
    if (mode === "agent" && resolved.address !== agent!.accountId) {
      throw new StoreError(
        "forbidden",
        "Agent mode may only authorize transactions for the dedicated testnet agent wallet."
      );
    }
    walletsByOpId.set(op.id, resolved);
  }

  const primaryWallet = explicitWallet ?? walletsByOpId.get(operations[0].id)!;
  const signerAccount =
    mode === "agent"
      ? agent!.accountId
      : inputSignerAccount
        ? normalizeAddressForNetwork(primaryWallet.network, inputSignerAccount, "signerAccount")
        : primaryWallet.address;

  if (mode === "wallet" && normalizeAddressLoose(primaryWallet.address) !== normalizeAddressLoose(signerAccount)) {
    throw new StoreError("forbidden", "signerAccount does not match the verified workspace wallet.");
  }

  return { walletsByOpId, primaryWallet, signerAccount };
}

/**
 * Authorizes an independently verified execution plan under strict separation of duties (`APPROVERS`),
 * binds an immutable `AuthorizationBindingSpec` hash, records an audit entry, and atomically reserves
 * operation capital + gas reserves in `capital_allocations`.
 */
export async function authorizeExecutionPlan(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    planId: string;
    mode: "agent" | "wallet";
    signerAccount?: string;
    approvedContracts?: string[];
    expirySeconds?: number;
    walletId?: string;
  }
): Promise<ScopedAuthorizationRecord> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validPlanId = requireUuid(input.planId, "plan");
  if (input.walletId !== undefined) requireUuid(input.walletId, "wallet");
  if (input.mode !== "agent" && input.mode !== "wallet") {
    throw new StoreError("invalid", "Execution mode must be 'agent' or 'wallet'.");
  }
  if (input.expirySeconds !== undefined && (!Number.isFinite(input.expirySeconds) || input.expirySeconds <= 0)) {
    throw new StoreError("invalid", "expirySeconds must be a positive number.");
  }

  return transaction(db, userId, async (tx) => {
    const ws = await requireRole(tx, userId, validWsId, APPROVERS);
    assertMainnetExecutionDisabled(ws.settlement_network, ws.environment);
    if (ws.environment === "demo") {
      throw new StoreError("forbidden", "Demo workspaces are simulations and cannot authorize financial execution.");
    }

    // Serialize workspace authorizations and spend limit accounting before reading daily/objective totals.
    await tx.query("select id from workspaces where id = $1 for update", [validWsId]);

    await releaseExpiredOrRevokedInTx(tx, validWsId);

    const planRow = (
      await tx.query<Row>(
        "select * from execution_plans where workspace_id = $1 and id = $2 for update",
        [validWsId, validPlanId]
      )
    ).rows[0];
    if (!planRow) throw new StoreError("not_found", "Execution plan not found in this workspace.");
    const plan = toRecord<ExecutionPlanRecord>(planRow);

    if (!AUTHORIZABLE_PLAN_STATUSES.has(plan.status)) {
      throw new StoreError("conflict", `Execution plan in status '${plan.status}' cannot be authorized.`);
    }
    if (Date.parse(plan.expiresAt) <= Date.now()) {
      throw new StoreError("conflict", "Execution plan has expired; replan before authorizing.");
    }

    const activeAuth = await tx.query<{ id: string }>(
      `select id from authorizations
       where workspace_id = $1 and plan_id = $2 and revoked_at is null and expires_at > now()
       limit 1`,
      [validWsId, validPlanId]
    );
    if (activeAuth.rows[0]) {
      throw new StoreError("conflict", "An active authorization already exists for this execution plan.");
    }

    const opRows = (
      await tx.query<Row>(
        `select * from execution_plan_operations
         where workspace_id = $1 and plan_id = $2
         order by sequence_order asc, created_at asc
         for update`,
        [validWsId, validPlanId]
      )
    ).rows;
    if (opRows.length === 0) {
      throw new StoreError("invalid", "Execution plan has no operations to authorize.");
    }
    const operations = opRows.map((r) => toRecord<ExecutionPlanOperationRecord>(r));

    for (const op of operations) {
      assertMainnetExecutionDisabled(op.network, ws.environment);
      if (BLOCKED_OP_STATUSES.has(op.status) || op.status === "submitting" || op.submissionCount > 0) {
        throw new StoreError("conflict", `Operation ${op.operationKey} is in non-authorizable status '${op.status}'.`);
      }
    }

    const decisionRow = (
      await tx.query<Row>(
        "select * from financial_decisions where workspace_id = $1 and id = $2",
        [validWsId, plan.decisionId]
      )
    ).rows[0];
    if (!decisionRow) throw new StoreError("not_found", "Linked financial decision not found.");
    if (!decisionRow.verification_passed || !decisionRow.execution_eligible) {
      throw new StoreError(
        "conflict",
        "Financial decision failed independent verification or is not execution-eligible."
      );
    }
    if (!["selected", "recovering"].includes(String(decisionRow.status))) {
      throw new StoreError("conflict", `Financial decision status '${decisionRow.status}' is not eligible.`);
    }
    if (
      decisionRow.objective_id !== plan.objectiveId ||
      decisionRow.selected_strategy_id !== plan.strategyId ||
      decisionRow.objective_revision !== plan.objectiveRevision ||
      decisionRow.world_revision_hash !== plan.worldRevisionHash ||
      Number(decisionRow.policy_version) !== plan.policyVersion
    ) {
      throw new StoreError("conflict", "Execution plan metadata does not match the verified financial decision.");
    }

    const objRow = (
      await tx.query<Row>(
        "select * from objectives where workspace_id = $1 and id = $2 for update",
        [validWsId, plan.objectiveId]
      )
    ).rows[0];
    if (!objRow) throw new StoreError("not_found", "Objective not found in this workspace.");
    const objective = toRecord<ObjectiveRecord>(objRow);
    if (!LIVE_OBJECTIVE_STATUSES.has(objective.status)) {
      throw new StoreError("conflict", `Objective is in non-live status '${objective.status}'.`);
    }
    if (Date.parse(objective.deadline) <= Date.now()) {
      throw new StoreError("conflict", "Objective deadline has already passed.");
    }
    if (objectiveRevision(objective) !== plan.objectiveRevision) {
      throw new StoreError("conflict", "Objective terms changed after planning; replan before authorizing.");
    }

    const policyRow = (
      await tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
        [validWsId]
      )
    ).rows[0];
    if (!policyRow) throw new StoreError("not_found", "Financial policy not found.");
    const policy = toRecord<FinancialPolicyRecord>(policyRow);
    if (policy.permissions?.executionPaused) {
      throw new StoreError("conflict", "Execution is paused by workspace emergency controls.");
    }
    if (input.mode === "agent" && policy.permissions?.allowAgentExecution === false) {
      throw new StoreError("forbidden", "Policy prohibits delegated agent execution.");
    }
    if (policy.version !== plan.policyVersion) {
      throw new StoreError("conflict", "Financial policy version changed after planning; replan before authorizing.");
    }

    const maxSlippage = Math.min(policy.maxSlippageBps ?? 10_000, objective.maxSlippageBps);
    const payloadSlippage =
      typeof plan.payload?.slippageBps === "number" && Number.isInteger(plan.payload.slippageBps)
        ? plan.payload.slippageBps
        : maxSlippage;
    if (payloadSlippage < 0 || payloadSlippage > maxSlippage) {
      throw new StoreError("conflict", `Plan slippage (${payloadSlippage} bps) exceeds limit (${maxSlippage} bps).`);
    }

    for (const op of operations) {
      const check = isPlanOperationAllowedByPolicy(op.kind, op.network, policy);
      if (!check.ok) throw new StoreError("forbidden", check.reason);
      if (op.expiresAt && Date.parse(op.expiresAt) <= Date.now()) {
        throw new StoreError("conflict", `Operation ${op.operationKey} quote/window has already expired.`);
      }
      const quoteExpiry = extractQuoteExpiryIso(op);
      if (quoteExpiry && Date.parse(quoteExpiry) <= Date.now()) {
        throw new StoreError("conflict", `Operation ${op.operationKey} quote has expired.`);
      }
    }

    // Verify linked evidence records remain valid and unexpired.
    const { rows: invalidEvidence } = await tx.query<{ id: string; current_status: string }>(
      `select e.id,
         case
           when e.invalidated_at is not null then e.invalidation_reason
           when p.revoked_at is not null then 'provider_revoked'
           when e.expires_at <= now() then 'expired'
           else e.verification_status
         end as current_status
       from strategy_evidence se
       join evidence_records e on e.id = se.evidence_id
       join evidence_providers p on p.id = e.provider_id
       where se.workspace_id = $1 and se.strategy_id = $2`,
      [validWsId, plan.strategyId]
    );
    const badEvidence = invalidEvidence.find((e) => e.current_status !== "valid");
    if (badEvidence) {
      throw new StoreError(
        "conflict",
        `Strategy evidence ${badEvidence.id} is no longer valid (${badEvidence.current_status}).`
      );
    }

    const { walletsByOpId, primaryWallet, signerAccount } = await resolveOperationWalletsInTx(
      tx,
      validWsId,
      operations,
      input.mode,
      input.walletId,
      input.signerAccount
    );

    // Enforce dedicated testnet agent HBAR cap.
    if (input.mode === "agent") {
      let totalAgentHbar = ZERO;
      for (const op of operations) {
        if (normalizeAssetId(op.inputAssetId) === "HBAR") {
          const amt = BigInt(parseExactBaseUnits(op.inputAmount, "inputAmount", true));
          if (amt > AGENT_MAX_TINYBARS) {
            throw new StoreError("conflict", "Agent mode operation exceeds AGENT_MAX_TINYBARS (5 HBAR).");
          }
          totalAgentHbar += amt;
        }
      }
      if (totalAgentHbar > AGENT_MAX_TINYBARS) {
        throw new StoreError("conflict", "Agent mode cumulative HBAR exceeds AGENT_MAX_TINYBARS (5 HBAR).");
      }
    }

    // Validate contract and recipient allowlists.
    const declaredContracts = new Set<string>();
    const planWalletAddrs = new Set(Array.from(walletsByOpId.values()).map((w) => normalizeAddressLoose(w.address)));
    const normalizedRecipient = normalizeAddressForNetwork(
      objective.network,
      objective.destinationAccountId,
      "recipient"
    );

    for (const op of operations) {
      const c = extractDeclaredContract(op);
      if (c) declaredContracts.add(c);
      const r = extractDeclaredRecipient(op);
      if (r && r !== normalizedRecipient && !planWalletAddrs.has(r)) {
        throw new StoreError("conflict", `Operation ${op.operationKey} recipient ${r} is outside authorized scope.`);
      }
    }

    let approvedContracts: string[];
    if (input.approvedContracts !== undefined) {
      approvedContracts = uniqueSorted(input.approvedContracts.map(normalizeContractOrId));
      for (const c of declaredContracts) {
        if (!approvedContracts.includes(c)) {
          throw new StoreError("conflict", `Operation contract ${c} is not in approvedContracts allowlist.`);
        }
      }
    } else {
      approvedContracts = uniqueSorted(Array.from(declaredContracts).map(normalizeContractOrId));
    }

    const binding = buildScopedAuthorizationBinding({
      workspaceId: validWsId,
      objective,
      decisionId: plan.decisionId,
      strategyId: plan.strategyId,
      strategyRevision: plan.strategyRevision,
      worldRevisionHash: plan.worldRevisionHash,
      plan,
      operations,
      policy,
      mode: input.mode,
      signerAccount,
      approvedContracts,
      recipient: objective.destinationAccountId,
      slippageBps: payloadSlippage,
      expirySeconds: input.expirySeconds,
    });

    // Enforce cumulative objective-level execution cost & capital expenditure limits, plus workspace 24h daily limit.
    const objUsageRow = (
      await tx.query<{ used_capex: string; used_fees: string }>(
        `select coalesce(sum(a.max_amount_usdc), 0)::text as used_capex,
                coalesce(sum(
                  case
                    when (a.scope_payload->'binding'->>'maxTotalFeesUsdc') ~ '^\\d+$'
                    then (a.scope_payload->'binding'->>'maxTotalFeesUsdc')::numeric
                    else 0
                  end
                ), 0)::text as used_fees
         from authorizations a
         where a.workspace_id = $1
           and a.objective_id = $2
           and a.revoked_at is null
           and not (
             a.plan_id is not null
             and exists (
               select 1 from execution_plans ep
               where ep.workspace_id = $1 and ep.id = a.plan_id and ep.status = 'cancelled'
             )
             and not exists (
               select 1 from execution_plan_operations op
               where op.workspace_id = $1 and op.plan_id = a.plan_id
                 and (op.submission_count > 0 or op.status in ('submitting', 'submitted', 'confirming', 'confirmed', 'reconciliation_required'))
             )
           )`,
        [validWsId, objective.id]
      )
    ).rows[0];
    const usedObjCapEx = BigInt(objUsageRow?.used_capex ?? "0");
    const usedObjExecCost = BigInt(objUsageRow?.used_fees ?? "0");

    const maxExecCostCap = (() => {
      const oCap = BigInt(parseExactBaseUnits(objective.maxExecutionCostUsdc, "maxExecutionCostUsdc", true));
      const pCap = policy.maxExecutionCostUsdc
        ? BigInt(parseExactBaseUnits(policy.maxExecutionCostUsdc, "maxExecutionCostUsdc", true))
        : oCap;
      return oCap < pCap ? oCap : pCap;
    })();
    if (usedObjExecCost + BigInt(binding.maxTotalFeesUsdc) > maxExecCostCap) {
      throw new StoreError("conflict", "Planned execution fees exceed cumulative policy/objective execution cost limit.");
    }

    const { totalUsdc: maxAmountUsdc, perOpUsdc } = estimatePlanMaxAmountUsdc(
      objective,
      plan,
      operations,
      isRecord(decisionRow.payload) ? decisionRow.payload : null,
      binding.maxTotalFeesUsdc
    );
    const maxPerOp = BigInt(parseExactBaseUnits(policy.maxPerOperationUsdc, "maxPerOperationUsdc", true));
    for (const opUsdc of perOpUsdc) {
      if (BigInt(opUsdc) > maxPerOp) {
        throw new StoreError("conflict", "Operation spend exceeds policy maxPerOperationUsdc.");
      }
    }

    const objCapEx = BigInt(parseExactBaseUnits(objective.maxCapitalExpenditureUsdc, "maxCapitalExpenditureUsdc", true));
    const polCapEx = policy.maxCapitalExpenditureUsdc
      ? BigInt(parseExactBaseUnits(policy.maxCapitalExpenditureUsdc, "maxCapitalExpenditureUsdc", true))
      : objCapEx;
    const effectiveCapEx = objCapEx < polCapEx ? objCapEx : polCapEx;
    if (usedObjCapEx + BigInt(maxAmountUsdc) > effectiveCapEx) {
      throw new StoreError("conflict", "Authorized cumulative capital expenditure exceeds policy/objective limit.");
    }

    const dailyUsed = await computeWorkspaceDailyUsedUsdcInTx(tx, validWsId);
    const maxDaily = BigInt(parseExactBaseUnits(policy.maxDailySpendUsdc, "maxDailySpendUsdc", true));
    if (dailyUsed + BigInt(maxAmountUsdc) > maxDaily) {
      throw new StoreError("conflict", "Authorization exceeds 24-hour workspace spending limit.");
    }

    // Ensure expires_at strictly exceeds transaction now() to satisfy check (expires_at > created_at).
    const dbNowRow = (await tx.query<{ now: Date }>("select now() as now")).rows[0];
    const dbNowMs = dbNowRow?.now instanceof Date ? dbNowRow.now.getTime() : Date.now();
    const expiresAtIso =
      Date.parse(binding.expiresAt) > dbNowMs
        ? binding.expiresAt
        : new Date(dbNowMs + 50).toISOString();
    const effectiveBinding: AuthorizationBindingSpec =
      expiresAtIso === binding.expiresAt ? binding : { ...binding, expiresAt: expiresAtIso };
    const effectiveIntentHash = computeBindingIntentHash(effectiveBinding);
    const effectiveReference = `intent:${effectiveIntentHash}`;

    // Capture verified public keys accessible to the authorizing user for offline signature verification.
    const signerPublicKeys: Record<string, { keyType: "ED25519" | "ECDSA_SECP256K1"; publicKey: string }> = {};
    const verifiedSigners = uniqueSorted(
      Array.from(walletsByOpId.values())
        .filter((w) => w.network.startsWith("hedera-"))
        .map((w) => `${w.network}::${w.address}`)
    );
    for (const pair of verifiedSigners) {
      const [net, addr] = pair.split("::");
      const keyRow = (
        await tx.query<{ key_type: "ED25519" | "ECDSA_SECP256K1"; public_key: string }>(
          "select key_type, public_key from verified_wallets where network = $1 and account_id = $2",
          [net, addr]
        )
      ).rows[0];
      if (keyRow) {
        signerPublicKeys[addr] = { keyType: keyRow.key_type, publicKey: keyRow.public_key };
      }
    }

    // Atomically reserve operation capital and gas reserves while tracking in-plan produced outputs.
    const allocationIds: string[] = [];
    const primaryAllocByOpId = new Map<string, string>();
    const gasAllocByOpId: Record<string, { allocationId: string; assetId: string; amount: BaseUnits }> = {};
    const operationWallets: Record<string, string> = {};
    const operationSigners: Record<string, string> = {};
    const producedPool = new Map<string, bigint>();
    const opsByKey = new Map(operations.map((o) => [o.operationKey, o]));

    for (const op of operations) {
      const wallet = walletsByOpId.get(op.id)!;
      operationWallets[op.id] = wallet.id;
      operationSigners[op.id] = wallet.address;

      const inputAsset = normalizeAssetId(op.inputAssetId);
      let requiredInput = BigInt(parseExactBaseUnits(op.inputAmount, "inputAmount", true));

      // Subtract outputs produced by upstream operations that this op explicitly depends on.
      if (requiredInput > ZERO && op.dependsOnKeys.length > 0) {
        for (const depKey of op.dependsOnKeys) {
          const upstream = opsByKey.get(depKey);
          if (!upstream || !upstream.outputAssetId) continue;
          const upOutAsset = normalizeAssetId(upstream.outputAssetId);
          if (upOutAsset === inputAsset && (upstream.network === op.network || op.kind === "cross-chain-transfer")) {
            const poolKey = `${upstream.operationKey}::${upOutAsset}`;
            const availableFromUpstream = producedPool.get(poolKey) ?? ZERO;
            const consume = availableFromUpstream < requiredInput ? availableFromUpstream : requiredInput;
            if (consume > ZERO) {
              requiredInput -= consume;
              producedPool.set(poolKey, availableFromUpstream - consume);
            }
          }
        }
      }

      const gasSpec = extractGasReserveSpec(op);
      const reserveSameAsset = gasSpec !== null && gasSpec.assetId === inputAsset;
      const primaryAmount = requiredInput + (reserveSameAsset ? BigInt(gasSpec!.amount) : ZERO);

      if (primaryAmount > ZERO) {
        const { allocationId } = await reserveOperationCapitalInTx(tx, validWsId, {
          walletId: wallet.id,
          network: op.network,
          assetId: inputAsset,
          amount: primaryAmount.toString(),
          objectiveId: objective.id,
          planId: plan.id,
          operationId: op.id,
        });
        allocationIds.push(allocationId);
        primaryAllocByOpId.set(op.id, allocationId);
        if (reserveSameAsset) {
          gasAllocByOpId[op.id] = { allocationId, assetId: inputAsset, amount: gasSpec!.amount };
        }
      }

      if (gasSpec !== null && !reserveSameAsset && BigInt(gasSpec.amount) > ZERO) {
        const { allocationId } = await reserveOperationCapitalInTx(tx, validWsId, {
          walletId: wallet.id,
          network: op.network,
          assetId: gasSpec.assetId,
          amount: gasSpec.amount,
          objectiveId: objective.id,
          planId: plan.id,
        });
        allocationIds.push(allocationId);
        gasAllocByOpId[op.id] = { allocationId, assetId: gasSpec.assetId, amount: gasSpec.amount };
      }

      if (op.outputAssetId) {
        const outAmt = op.minOutputAmount ?? op.expectedOutputAmount;
        if (outAmt !== null) {
          const produced = BigInt(parseExactBaseUnits(outAmt, "producedOutput", true));
          if (produced > ZERO) {
            producedPool.set(`${op.operationKey}::${normalizeAssetId(op.outputAssetId)}`, produced);
          }
        }
      }
    }

    // Enforce minimum USD stablecoin treasury reserve AFTER atomic reservation.
    const objMinRes = BigInt(parseExactBaseUnits(objective.minTreasuryReserveUsdc, "minTreasuryReserveUsdc", true));
    const polMinRes = policy.minTreasuryReserveUsdc
      ? BigInt(parseExactBaseUnits(policy.minTreasuryReserveUsdc, "minTreasuryReserveUsdc", true))
      : ZERO;
    const effectiveMinReserve = objMinRes > polMinRes ? objMinRes : polMinRes;
    if (effectiveMinReserve > ZERO) {
      const { rows: stableWallets } = await tx.query<{
        wallet_id: string;
        network: NetworkId;
        asset_id: string;
        snap_amount: string;
        held_amount: string;
      }>(
        `select w.id as wallet_id, w.network, s.asset_id, s.amount as snap_amount,
           coalesce((
             select sum(a.amount) from capital_allocations a
             where a.wallet_id = w.id and a.asset_id = s.asset_id
               and (a.state in ('reserved', 'committed', 'in_flight') or (a.state = 'finalized' and a.updated_at >= s.observed_at))
           ), 0) as held_amount
         from wallets w
         join lateral (
           select asset_id, amount, observed_at from asset_snapshots
           where wallet_id = w.id and observed_at > now() - $2::interval
           order by observed_at desc
         ) s on true
         where w.workspace_id = $1 and w.disabled_at is null and w.role in ('settlement', 'funding')`,
        [validWsId, SNAPSHOT_MAX_AGE_INTERVAL]
      );
      const seenWalletAsset = new Set<string>();
      let remainingUsdcReserve = ZERO;
      for (const row of stableWallets) {
        const k = `${row.wallet_id}::${row.asset_id}`;
        if (seenWalletAsset.has(k)) continue;
        seenWalletAsset.add(k);
        const st = isUsdStablecoin(row.network, row.asset_id);
        if (!st.isStable) continue;
        const unreserved = BigInt(row.snap_amount) - BigInt(row.held_amount);
        if (unreserved > ZERO) {
          remainingUsdcReserve += BigInt(rescaleDecimalsFloor(unreserved.toString(), st.decimals, 6));
        }
      }
      if (remainingUsdcReserve < effectiveMinReserve) {
        throw new StoreError(
          "conflict",
          `Remaining unreserved treasury stablecoins (${remainingUsdcReserve.toString()}) fall below minimum reserve (${effectiveMinReserve.toString()}).`
        );
      }
    }

    const scopePayload = {
      v: 1,
      intentHash: effectiveIntentHash,
      binding: effectiveBinding,
      allocationIds,
      walletId: primaryWallet.id,
      operationWallets,
      operationSigners,
      gasAllocations: gasAllocByOpId,
      signerPublicKeys,
    };

    const authRow = (
      await tx.query<Row>(
        `insert into authorizations (
           workspace_id, policy_id, objective_id, strategy_id, approved_operations,
           max_amount_usdc, authorized_by, reference, expires_at,
           plan_id, strategy_revision, world_revision_hash, recovery_budget_usdc, slippage_bps, scope_payload
         ) values (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           $10, $11, $12, $13, $14, $15
         ) returning id, expires_at, revoked_at`,
        [
          validWsId,
          policy.id,
          objective.id,
          plan.strategyId,
          effectiveBinding.approvedOperations,
          maxAmountUsdc,
          userId,
          effectiveReference,
          effectiveBinding.expiresAt,
          plan.id,
          plan.strategyRevision,
          plan.worldRevisionHash,
          effectiveBinding.recoveryBudgetUsdc,
          effectiveBinding.slippageBps,
          JSON.stringify(scopePayload),
        ]
      )
    ).rows[0];
    const authorizationId = String(authRow.id);

    for (const op of operations) {
      const allocId = primaryAllocByOpId.get(op.id) ?? op.allocationId ?? null;
      const nextStatus = allocId ? "reserved" : "authorized";
      await tx.query(
        `update execution_plan_operations
         set authorization_id = $3,
             wallet_id = $4,
             allocation_id = coalesce($5::uuid, allocation_id),
             status = $6,
             updated_at = now()
         where workspace_id = $1 and id = $2`,
        [validWsId, op.id, authorizationId, operationWallets[op.id], allocId, nextStatus]
      );
    }

    await tx.query(
      "update execution_plans set status = 'authorized', updated_at = now() where workspace_id = $1 and id = $2",
      [validWsId, plan.id]
    );

    await appendAuditInTx(tx, validWsId, {
      recordType: "financial_authorization",
      objectiveId: objective.id,
      payload: {
        authorizationId,
        planId: plan.id,
        decisionId: plan.decisionId,
        strategyId: plan.strategyId,
        intentHash: effectiveIntentHash,
        reference: effectiveReference,
        binding: effectiveBinding,
        allocationIds,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'execute', 'plan_authorized', 'authorization', $3, $4)`,
      [
        validWsId,
        objective.id,
        authorizationId,
        JSON.stringify({
          planId: plan.id,
          mode: input.mode,
          signerAccount: effectiveBinding.signerAccount,
          intentHash: effectiveIntentHash,
          allocationIds,
        }),
      ]
    );

    return {
      authorizationId,
      intentHash: effectiveIntentHash,
      reference: effectiveReference,
      binding: effectiveBinding,
      allocationIds,
      expiresAt:
        authRow.expires_at instanceof Date ? authRow.expires_at.toISOString() : String(authRow.expires_at),
      revokedAt: authRow.revoked_at
        ? authRow.revoked_at instanceof Date
          ? authRow.revoked_at.toISOString()
          : String(authRow.revoked_at)
        : null,
    };
  });
}

/**
 * Atomically reserves capital against a fresh balance snapshot for a verified funding/settlement wallet.
 * Serialized on the wallet row lock (`for update`) so concurrent objectives can never double-spend.
 */
export async function reserveOperationCapitalInTx(
  tx: Tx,
  workspaceId: string,
  req: CapitalReservationRequest
): Promise<{ allocationId: string }> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validWalletId = requireUuid(req.walletId, "wallet");
  const validObjectiveId = requireUuid(req.objectiveId, "objective");
  const validExecutionId = req.executionId !== undefined ? requireUuid(req.executionId, "execution") : undefined;
  const validPlanId = req.planId !== undefined ? requireUuid(req.planId, "plan") : undefined;
  const validOpId = req.operationId !== undefined ? requireUuid(req.operationId, "operation") : undefined;
  const assetId = normalizeAssetId(req.assetId);
  const amount = parseExactBaseUnits(req.amount, "amount", false);

  const walletRow = (
    await tx.query<{
      id: string;
      network: NetworkId;
      role: string;
      ownership_verified_at: Date | string | null;
    }>(
      `select id, network, role, ownership_verified_at
       from wallets
       where workspace_id = $1 and id = $2 and disabled_at is null and role in ('settlement', 'funding')
       for update`,
      [validWsId, validWalletId]
    )
  ).rows[0];
  if (!walletRow) {
    throw new StoreError("not_found", "Active verified funding or settlement wallet not found in this workspace.");
  }
  if (walletRow.network !== req.network) {
    throw new StoreError("invalid", `Wallet network ${walletRow.network} does not match requested ${req.network}.`);
  }
  if (!walletRow.ownership_verified_at) {
    throw new StoreError("forbidden", "Wallet ownership must be verified before reserving capital.");
  }

  const allocation = await reserveInTx(tx, validWsId, {
    walletId: validWalletId,
    assetId,
    amount,
    objectiveId: validObjectiveId,
  });

  if (validExecutionId !== undefined) {
    await tx.query(
      `update capital_allocations
       set execution_id = $3, updated_at = now()
       where workspace_id = $1 and id = $2`,
      [validWsId, allocation.id, validExecutionId]
    );
  }

  if (validOpId !== undefined) {
    const opRow = (
      await tx.query<{ id: string; plan_id: string; allocation_id: string | null }>(
        `select id, plan_id, allocation_id
         from execution_plan_operations
         where workspace_id = $1 and id = $2
         for update`,
        [validWsId, validOpId]
      )
    ).rows[0];
    if (opRow) {
      if (validPlanId && opRow.plan_id !== validPlanId) {
        throw new StoreError("invalid", "Operation does not belong to the specified execution plan.");
      }
      if (opRow.allocation_id && opRow.allocation_id !== allocation.id) {
        const existingAlloc = (
          await tx.query<{ state: string }>(
            "select state from capital_allocations where workspace_id = $1 and id = $2",
            [validWsId, opRow.allocation_id]
          )
        ).rows[0];
        if (existingAlloc && existingAlloc.state !== "released") {
          throw new StoreError("conflict", "Operation already holds an active capital reservation.");
        }
      }
      await tx.query(
        `update execution_plan_operations
         set allocation_id = $3,
             wallet_id = coalesce(wallet_id, $4::uuid),
             execution_id = coalesce(execution_id, $5::uuid),
             updated_at = now()
         where workspace_id = $1 and id = $2`,
        [validWsId, validOpId, allocation.id, validWalletId, validExecutionId ?? null]
      );
    }
  }

  return { allocationId: allocation.id };
}

/**
 * Enforces the exact capital allocation lifecycle:
 * `'reserved' -> 'committed' -> 'in_flight' -> 'finalized' | 'released'`
 * (plus `'reserved' -> 'released'` and `'committed' -> 'released'` when cancelled unsubmitted).
 */
export async function transitionCapitalAllocationState(
  tx: Tx,
  workspaceId: string,
  allocationId: string,
  fromStates: Array<"reserved" | "committed" | "in_flight">,
  toState: "committed" | "in_flight" | "finalized" | "released",
  actualAmount?: BaseUnits,
  executionId?: string
): Promise<void> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validAllocId = requireUuid(allocationId, "allocation");
  const validExecutionId = executionId !== undefined ? requireUuid(executionId, "execution") : undefined;

  if (!Array.isArray(fromStates) || fromStates.length === 0) {
    throw new StoreError("invalid", "fromStates must contain at least one source state.");
  }
  for (const s of fromStates) {
    if (s !== "reserved" && s !== "committed" && s !== "in_flight") {
      throw new StoreError("invalid", `Invalid source allocation state: ${String(s)}`);
    }
  }
  if (!["committed", "in_flight", "finalized", "released"].includes(toState)) {
    throw new StoreError("invalid", `Invalid target allocation state: ${String(toState)}`);
  }

  const parsedActual =
    actualAmount !== undefined ? parseExactBaseUnits(actualAmount, "actualAmount", false) : null;

  const current = (
    await tx.query<{ state: string; execution_id: string | null }>(
      `select state, execution_id
       from capital_allocations
       where workspace_id = $1 and id = $2
       for update`,
      [validWsId, validAllocId]
    )
  ).rows[0];
  if (!current) {
    throw new StoreError("not_found", "Capital allocation not found in this workspace.");
  }
  if (!fromStates.includes(current.state as "reserved" | "committed" | "in_flight")) {
    throw new StoreError(
      "conflict",
      `Capital allocation is in state '${current.state}', expected one of [${fromStates.join(", ")}].`
    );
  }
  const allowedTargets = ALLOWED_ALLOCATION_EDGES[current.state as "reserved" | "committed" | "in_flight"];
  if (!allowedTargets || !allowedTargets.has(toState)) {
    throw new StoreError("conflict", `Capital allocation cannot transition from '${current.state}' to '${toState}'.`);
  }
  if (current.execution_id && validExecutionId && current.execution_id !== validExecutionId) {
    throw new StoreError("conflict", "Capital allocation is already bound to a different execution.");
  }

  const resolvedExecutionId = validExecutionId ?? current.execution_id;
  if (toState !== "released" && !resolvedExecutionId) {
    throw new StoreError(
      "invalid",
      `Transitioning capital allocation to '${toState}' requires a non-null executionId.`
    );
  }

  const { rows } = await tx.query<{ id: string }>(
    `update capital_allocations
     set state = $3,
         amount = coalesce($4::numeric, amount),
         execution_id = coalesce($5::uuid, execution_id),
         updated_at = now()
     where workspace_id = $1 and id = $2 and state = any($6::text[])
     returning id`,
    [validWsId, validAllocId, toState, parsedActual, validExecutionId ?? null, fromStates]
  );
  if (!rows[0]) {
    throw new StoreError("conflict", "Capital allocation state changed concurrently.");
  }
}

interface WalletTxCheckInput {
  network: NetworkId;
  operationKind: PlanOperationKind;
  operationInputAsset: string;
  operationInputAmount: BaseUnits;
  expectedEffects: Record<string, unknown>;
  settlementVerification: Record<string, unknown>;
  binding: AuthorizationBindingSpec;
  signerAccount: string;
  signedTxBase64: string;
  cachedKey: { keyType: "ED25519" | "ECDSA_SECP256K1"; publicKey: string } | null;
}

async function verifyWalletSignedTx(input: WalletTxCheckInput): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  if (!input.signedTxBase64.trim()) {
    results.push({
      check: "wallet_signed_intent",
      passed: false,
      detail: "Signed transaction payload cannot be empty.",
    });
    results.push({
      check: "wallet_signed_signature",
      passed: false,
      detail: "Cannot verify signature on empty signed transaction.",
    });
    return results;
  }

  let tx: Transaction;
  try {
    tx = Transaction.fromBytes(Buffer.from(input.signedTxBase64, "base64"));
  } catch {
    results.push({
      check: "wallet_signed_intent",
      passed: false,
      detail: "Signed transaction bytes could not be decoded.",
    });
    results.push({
      check: "wallet_signed_signature",
      passed: false,
      detail: "Cannot verify signature of malformed transaction bytes.",
    });
    return results;
  }

  const mergedExpected: Record<string, unknown> = {
    ...input.settlementVerification,
    ...input.expectedEffects,
  };
  const txIdStr = tx.transactionId?.toString() ?? "";
  const payerInTx = txIdStr.split("@")[0] ?? "";
  const intentProblems: string[] = [];

  if (payerInTx !== input.signerAccount) {
    intentProblems.push(`payer '${payerInTx}' != authorized signer '${input.signerAccount}'`);
  }
  if (typeof mergedExpected.transactionId === "string" && mergedExpected.transactionId && txIdStr !== mergedExpected.transactionId) {
    intentProblems.push(`transactionId '${txIdStr}' != expected '${mergedExpected.transactionId}'`);
  }

  const isHederaSwap = input.operationKind === "local-swap" || input.operationKind === "saucerswap-v2-swap";
  if (isHederaSwap && !(tx instanceof ContractExecuteTransaction)) {
    intentProblems.push("Hedera swap requires a ContractExecuteTransaction.");
  }

  if (tx instanceof ContractExecuteTransaction) {
    const contractId = tx.contractId?.toString() ?? "";
    const normalizedContract = contractId ? normalizeAddressLoose(contractId) : "";
    if (!normalizedContract || !input.binding.approvedContracts.includes(normalizedContract)) {
      intentProblems.push(`contract '${contractId}' is not in approvedContracts allowlist`);
    }
    const expectedRouter =
      (typeof mergedExpected.router === "string" && mergedExpected.router) ||
      (typeof mergedExpected.contract === "string" && mergedExpected.contract) ||
      (typeof mergedExpected.contractId === "string" && mergedExpected.contractId) ||
      null;
    if (expectedRouter && normalizeAddressLoose(expectedRouter) !== normalizedContract) {
      intentProblems.push(`contract '${contractId}' != expected '${expectedRouter}'`);
    }

    const payableStr = tx.payableAmount?.toTinybars().toString() ?? "0";
    if (BigInt(payableStr) > BigInt(input.binding.maxInputAmount)) {
      intentProblems.push(`payableAmount '${payableStr}' exceeds binding maxInputAmount '${input.binding.maxInputAmount}'`);
    }
    const expectedPayable = tryBaseUnits(mergedExpected.payableTinybars);
    if (expectedPayable !== null && BigInt(payableStr) !== BigInt(expectedPayable)) {
      intentProblems.push(`payableAmount '${payableStr}' != expected '${expectedPayable}'`);
    } else if (expectedPayable === null && normalizeAssetId(input.operationInputAsset) === "HBAR") {
      if (BigInt(payableStr) !== BigInt(input.operationInputAmount)) {
        intentProblems.push(`payableAmount '${payableStr}' != operation inputAmount '${input.operationInputAmount}'`);
      }
    }

    if (mergedExpected.gasLimit !== undefined && String(tx.gas) !== String(mergedExpected.gasLimit)) {
      intentProblems.push(`gasLimit '${String(tx.gas)}' != expected '${String(mergedExpected.gasLimit)}'`);
    }
    if (typeof mergedExpected.calldata === "string" && mergedExpected.calldata) {
      const actualHex = Buffer.from(tx.functionParameters ?? []).toString("hex").toLowerCase();
      const expectedHex = mergedExpected.calldata.replace(/^0x/i, "").toLowerCase();
      if (actualHex !== expectedHex) {
        intentProblems.push("functionParameters calldata does not match authorized intent");
      }
    }
    const expectedMaxFee = tryBaseUnits(mergedExpected.maxTransactionFee ?? mergedExpected.maxNetworkFee);
    const actualMaxFee = tx.maxTransactionFee?.toTinybars().toString() ?? "";
    if (expectedMaxFee !== null && actualMaxFee !== expectedMaxFee) {
      intentProblems.push(`maxTransactionFee '${actualMaxFee}' != expected '${expectedMaxFee}'`);
    }
  } else if (!isHederaSwap && typeof mergedExpected.maxTransactionFee === "string") {
    const actualMaxFee = tx.maxTransactionFee?.toTinybars().toString() ?? "";
    if (actualMaxFee !== mergedExpected.maxTransactionFee) {
      intentProblems.push(`maxTransactionFee '${actualMaxFee}' != expected '${mergedExpected.maxTransactionFee}'`);
    }
  }

  results.push({
    check: "wallet_signed_intent",
    passed: intentProblems.length === 0,
    detail:
      intentProblems.length === 0
        ? "Signed Hedera transaction matches authorized intent bytes."
        : `Signed transaction intent mismatch: ${intentProblems.join("; ")}.`,
  });

  // Verify cryptographic signature using cached verified key or Mirror Node fallback (outside DB tx).
  let keyMeta = input.cachedKey;
  if (!keyMeta) {
    try {
      const remoteKey = await mirrorAccountKey(input.network, input.signerAccount);
      if (remoteKey && (remoteKey._type === "ED25519" || remoteKey._type === "ECDSA_SECP256K1")) {
        keyMeta = { keyType: remoteKey._type, publicKey: remoteKey.key };
      }
    } catch {
      keyMeta = null;
    }
  }

  if (!keyMeta) {
    results.push({
      check: "wallet_signed_signature",
      passed: false,
      detail: "Sender public key could not be verified.",
    });
    return results;
  }

  try {
    const publicKey =
      keyMeta.keyType === "ED25519"
        ? PublicKey.fromStringED25519(keyMeta.publicKey)
        : PublicKey.fromStringECDSA(keyMeta.publicKey);
    const sigValid = publicKey.verifyTransaction(tx);
    results.push({
      check: "wallet_signed_signature",
      passed: sigValid,
      detail: sigValid
        ? "Transaction carries a valid signature from the authorized signer account key."
        : "Transaction signature does not match the authorized signer account key.",
    });
  } catch {
    results.push({
      check: "wallet_signed_signature",
      passed: false,
      detail: "Failed to verify cryptographic signature against sender public key.",
    });
  }

  return results;
}

/**
 * Revalidates EVERY critical safety gate at submission time:
 * membership (`WRITERS`), mainnet safety guard, hash-binding integrity, unrevoked/unexpired authorization,
 * active plan/operation & no prior submission, objective revision/status/deadline, decision verification,
 * policy version & emergency pause, verified enabled wallet, available unreserved capital, non-expired
 * quotes & evidence, recipient & contract allowlists, agent limits, and wallet-signed Hedera intent bytes.
 */
export async function verifyPreSubmissionSafety(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    authorizationId: string;
    operationId: string;
    signedTxBase64?: string;
    nowIso?: string;
  }
): Promise<{
  allowed: boolean;
  checks: CheckResult[];
  intentHash: string;
}> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validAuthId = requireUuid(input.authorizationId, "authorization");
  const validOpId = requireUuid(input.operationId, "operation");

  const nowMs = input.nowIso !== undefined ? Date.parse(input.nowIso) : Date.now();
  if (Number.isNaN(nowMs)) {
    throw new StoreError("invalid", "nowIso must be a valid ISO-8601 timestamp.");
  }
  const nowIso = new Date(nowMs).toISOString();

  // Read all authoritative state in one short transaction; never hold DB tx across external RPC/Mirror calls.
  const state = await transaction(db, userId, async (tx) => {
    const ws = await requireRole(tx, userId, validWsId, WRITERS);
    const authRow = (
      await tx.query<Row>("select * from authorizations where workspace_id = $1 and id = $2", [
        validWsId,
        validAuthId,
      ])
    ).rows[0];
    if (!authRow) throw new StoreError("not_found", "Authorization not found in this workspace.");

    const opRow = (
      await tx.query<Row>("select * from execution_plan_operations where workspace_id = $1 and id = $2", [
        validWsId,
        validOpId,
      ])
    ).rows[0];
    if (!opRow) throw new StoreError("not_found", "Execution plan operation not found in this workspace.");

    const planRow = (
      await tx.query<Row>("select * from execution_plans where workspace_id = $1 and id = $2", [
        validWsId,
        opRow.plan_id,
      ])
    ).rows[0];
    if (!planRow) throw new StoreError("not_found", "Execution plan not found in this workspace.");

    const operation = toRecord<ExecutionPlanOperationRecord>(opRow);
    const plan = toRecord<ExecutionPlanRecord>(planRow);

    assertMainnetExecutionDisabled(ws.settlement_network, ws.environment);
    assertMainnetExecutionDisabled(operation.network, ws.environment);

    const objRow = (
      await tx.query<Row>("select * from objectives where workspace_id = $1 and id = $2", [
        validWsId,
        plan.objectiveId,
      ])
    ).rows[0];
    const policyRow = (
      await tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
        [validWsId]
      )
    ).rows[0];
    const decisionRow = (
      await tx.query<Row>("select * from financial_decisions where workspace_id = $1 and id = $2", [
        validWsId,
        plan.decisionId,
      ])
    ).rows[0];

    const scopePayload = isRecord(authRow.scope_payload) ? authRow.scope_payload : {};
    const opWallets = isRecord(scopePayload.operationWallets) ? scopePayload.operationWallets : {};
    const resolvedWalletId =
      operation.walletId ??
      (typeof opWallets[operation.id] === "string" ? opWallets[operation.id] : null) ??
      (typeof scopePayload.walletId === "string" ? scopePayload.walletId : null);

    const walletRow = resolvedWalletId
      ? (
          await tx.query<Row>("select * from wallets where workspace_id = $1 and id = $2", [
            validWsId,
            resolvedWalletId,
          ])
        ).rows[0]
      : undefined;

    const allocRow = operation.allocationId
      ? (
          await tx.query<Row>("select * from capital_allocations where workspace_id = $1 and id = $2", [
            validWsId,
            operation.allocationId,
          ])
        ).rows[0]
      : undefined;

    const gasAllocMap = isRecord(scopePayload.gasAllocations) ? scopePayload.gasAllocations : {};
    const gasEntry = isRecord(gasAllocMap[operation.id]) ? (gasAllocMap[operation.id] as Record<string, unknown>) : null;
    const gasAllocId = typeof gasEntry?.allocationId === "string" ? gasEntry.allocationId : null;
    const gasAllocRow =
      gasAllocId && gasAllocId !== operation.allocationId
        ? (
            await tx.query<Row>("select * from capital_allocations where workspace_id = $1 and id = $2", [
              validWsId,
              gasAllocId,
            ])
          ).rows[0]
        : undefined;

    // Check fresh snapshot coverage for operation's input asset (and separate gas asset if reserved).
    const loadSnapCoverage = async (
      wId: unknown,
      assetId: string,
      excludeAllocId: string | null
    ): Promise<{ snapAmount: string | null; heldOther: string }> => {
      const covRow = (
        await tx.query<{ snap_amount: string; held_other: string }>(
          `with snap as (
             select amount, observed_at from asset_snapshots
             where wallet_id = $1 and asset_id = $2 and observed_at > ($3::timestamptz - $4::interval)
             order by observed_at desc limit 1
           )
           select snap.amount as snap_amount,
             coalesce((
               select sum(a.amount) from capital_allocations a
               where a.wallet_id = $1 and a.asset_id = $2
                 and ($5::uuid is null or a.id <> $5::uuid)
                 and (a.state in ('reserved', 'committed', 'in_flight') or (a.state = 'finalized' and a.updated_at >= snap.observed_at))
             ), 0) as held_other
           from snap`,
          [wId, assetId, nowIso, SNAPSHOT_MAX_AGE_INTERVAL, excludeAllocId]
        )
      ).rows[0];
      return covRow
        ? { snapAmount: covRow.snap_amount, heldOther: covRow.held_other }
        : { snapAmount: null, heldOther: "0" };
    };

    const snapCoverage = walletRow
      ? await loadSnapCoverage(walletRow.id, normalizeAssetId(operation.inputAssetId), operation.allocationId ?? null)
      : { snapAmount: null, heldOther: "0" };
    const gasSnapCoverage =
      gasAllocRow && typeof gasAllocRow.wallet_id === "string" && typeof gasAllocRow.asset_id === "string"
        ? await loadSnapCoverage(gasAllocRow.wallet_id, gasAllocRow.asset_id, String(gasAllocRow.id))
        : null;

    // Check upstream operations in case this operation consumes an in-plan generated output.
    let upstreamCovered = false;
    if (!operation.allocationId && operation.dependsOnKeys.length > 0 && BigInt(operation.inputAmount) > ZERO) {
      const { rows: upRows } = await tx.query<{
        operation_key: string;
        output_asset_id: string | null;
        status: string;
        allocation_id: string | null;
      }>(
        `select operation_key, output_asset_id, status, allocation_id
         from execution_plan_operations
         where workspace_id = $1 and plan_id = $2 and operation_key = any($3::text[])`,
        [validWsId, plan.id, operation.dependsOnKeys]
      );
      for (const up of upRows) {
        if (
          up.output_asset_id &&
          normalizeAssetId(up.output_asset_id) === normalizeAssetId(operation.inputAssetId) &&
          up.allocation_id &&
          ["reserved", "ready", "authorized", "submitting", "submitted", "confirming"].includes(up.status)
        ) {
          upstreamCovered = true;
          break;
        }
      }
    }

    const priorSubmitted = (
      await tx.query<{ cnt: string }>(
        `select count(*)::text as cnt
         from execution_submission_attempts
         where workspace_id = $1 and operation_id = $2 and outcome in ('submitted', 'confirmed', 'timeout_uncertain')`,
        [validWsId, validOpId]
      )
    ).rows[0];

    const { rows: evidenceRows } = await tx.query<{
      id: string;
      verification_status: string;
      invalidated_at: Date | string | null;
      invalidation_reason: string | null;
      expires_at: Date | string | null;
      provider_revoked_at: Date | string | null;
    }>(
      `select e.id, e.verification_status, e.invalidated_at, e.invalidation_reason, e.expires_at,
         p.revoked_at as provider_revoked_at
       from strategy_evidence se
       join evidence_records e on e.id = se.evidence_id
       join evidence_providers p on p.id = e.provider_id
       where se.workspace_id = $1 and se.strategy_id = $2`,
      [validWsId, plan.strategyId]
    );

    const bindingRaw = isRecord(scopePayload.binding) ? scopePayload.binding : null;
    const expectedSigner =
      typeof bindingRaw?.signerAccount === "string" ? bindingRaw.signerAccount : null;
    const verifiedWalletKey =
      expectedSigner && operation.network.startsWith("hedera-")
        ? (
            await tx.query<{ key_type: "ED25519" | "ECDSA_SECP256K1"; public_key: string }>(
              "select key_type, public_key from verified_wallets where network = $1 and account_id = $2",
              [operation.network, expectedSigner]
            )
          ).rows[0]
        : undefined;

    const writerApproverRow = (
      await tx.query<{ cnt: number }>(
        `select count(distinct user_id)::int as cnt
         from workspace_members
         where workspace_id = $1 and role in ('owner', 'approver', 'operator')`,
        [validWsId]
      )
    ).rows[0];

    return {
      environment: ws.environment,
      authRow,
      scopePayload,
      operation,
      plan,
      objective: objRow ? toRecord<ObjectiveRecord>(objRow) : null,
      policy: policyRow ? toRecord<FinancialPolicyRecord>(policyRow) : null,
      decisionRow: decisionRow ?? null,
      wallet: walletRow ? toRecord<WalletRecord>(walletRow) : null,
      allocRow: allocRow ?? null,
      gasAllocRow: gasAllocRow ?? null,
      snapCoverage,
      gasSnapCoverage,
      upstreamCovered,
      priorSubmittedCount: Number(priorSubmitted?.cnt ?? "0"),
      evidenceRows,
      verifiedWalletKey: verifiedWalletKey ?? null,
      writerApproverCount: Number(writerApproverRow?.cnt ?? 0),
    };
  });

  const checks: CheckResult[] = [];
  const { authRow, scopePayload, operation, plan, objective, policy, decisionRow, wallet } = state;

  checks.push({
    check: "environment_live",
    passed: state.environment !== "demo",
    detail: state.environment !== "demo" ? "Live non-demo workspace." : "Demo workspaces cannot submit execution.",
  });

  const binding = isRecord(scopePayload.binding)
    ? (scopePayload.binding as unknown as AuthorizationBindingSpec)
    : null;
  const computedHash = binding
    ? computeBindingIntentHash(binding)
    : sha256Hex(canonicalJson({ authorizationId: validAuthId, operationId: validOpId }));

  const bindingValid = Boolean(
    binding &&
      typeof binding.workspaceId === "string" &&
      binding.workspaceId === validWsId &&
      binding.planId === plan.id &&
      binding.objectiveId === plan.objectiveId &&
      binding.strategyId === plan.strategyId &&
      binding.decisionId === plan.decisionId &&
      binding.strategyRevision === plan.strategyRevision &&
      binding.worldRevisionHash === plan.worldRevisionHash &&
      (!binding.operationId || binding.operationId === operation.id) &&
      (!operation.authorizationId || operation.authorizationId === validAuthId) &&
      authRow.plan_id === plan.id &&
      authRow.objective_id === plan.objectiveId &&
      authRow.strategy_id === plan.strategyId &&
      authRow.reference === `intent:${computedHash}` &&
      (scopePayload.intentHash === undefined || scopePayload.intentHash === computedHash)
  );
  checks.push({
    check: "binding_integrity",
    passed: bindingValid,
    detail: bindingValid
      ? "Scoped authorization binding matches sha256 intent hash and plan lineage."
      : "Authorization binding hash or plan/strategy lineage mismatch.",
  });

  checks.push({
    check: "authorization_unrevoked",
    passed: authRow.revoked_at === null,
    detail: authRow.revoked_at === null ? "Authorization is not revoked." : "Authorization has been revoked.",
  });

  const authExpiresMs =
    authRow.expires_at instanceof Date ? authRow.expires_at.getTime() : Date.parse(String(authRow.expires_at));
  const bindingExpiresMs = binding ? Date.parse(binding.expiresAt) : NaN;
  const authUnexpired = authExpiresMs > nowMs && (Number.isNaN(bindingExpiresMs) || bindingExpiresMs > nowMs);
  checks.push({
    check: "authorization_unexpired",
    passed: authUnexpired,
    detail: authUnexpired ? "Authorization is within its validity window." : "Authorization has expired.",
  });

  const planActive = ACTIVE_PLAN_STATUSES.has(plan.status) && Date.parse(plan.expiresAt) > nowMs;
  checks.push({
    check: "plan_active",
    passed: planActive,
    detail: planActive ? `Plan is active (${plan.status}).` : `Plan is inactive or expired (${plan.status}).`,
  });

  const opReady =
    !BLOCKED_OP_STATUSES.has(operation.status) &&
    operation.status !== "submitting" &&
    operation.submissionCount === 0 &&
    state.priorSubmittedCount === 0;
  checks.push({
    check: "operation_not_submitted",
    passed: opReady,
    detail: opReady
      ? "Operation has no prior submission attempts."
      : `Operation already submitted or closed (status=${operation.status}, attempts=${state.priorSubmittedCount}).`,
  });

  const objActive = Boolean(objective && LIVE_OBJECTIVE_STATUSES.has(objective.status));
  checks.push({
    check: "objective_active",
    passed: objActive,
    detail: objActive ? `Objective is live (${objective!.status}).` : "Objective is closed or missing.",
  });

  const objDeadlineOk = Boolean(objective && Date.parse(objective.deadline) > nowMs);
  checks.push({
    check: "objective_deadline",
    passed: objDeadlineOk,
    detail: objDeadlineOk ? "Objective deadline has not elapsed." : "Objective deadline has passed.",
  });

  const objRevOk = Boolean(
    objective &&
      binding &&
      objectiveRevision(objective) === binding.objectiveRevision &&
      objectiveRevision(objective) === plan.objectiveRevision
  );
  checks.push({
    check: "objective_revision",
    passed: objRevOk,
    detail: objRevOk
      ? "Objective terms match authorized revision."
      : "Objective terms changed after planning/authorization.",
  });

  const decisionOk = Boolean(
    decisionRow &&
      decisionRow.verification_passed === true &&
      decisionRow.execution_eligible === true &&
      ["selected", "recovering"].includes(String(decisionRow.status))
  );
  checks.push({
    check: "decision_verified",
    passed: decisionOk,
    detail: decisionOk ? "Financial decision verification remains valid." : "Financial decision is unverified or ineligible.",
  });

  const policyVersionOk = Boolean(
    policy &&
      binding &&
      policy.id === binding.policyId &&
      policy.version === binding.policyVersion &&
      policy.version === plan.policyVersion
  );
  checks.push({
    check: "policy_version",
    passed: policyVersionOk,
    detail: policyVersionOk
      ? `Active policy matches authorized version v${policy!.version}.`
      : "Financial policy changed after authorization.",
  });

  const notPaused = Boolean(policy && !policy.permissions?.executionPaused);
  checks.push({
    check: "emergency_pause",
    passed: notPaused,
    detail: notPaused ? "Emergency pause is not active." : "Execution is paused by workspace emergency controls.",
  });

  const separationOk = state.writerApproverCount <= 1 || String(authRow.authorized_by) !== userId;
  checks.push({
    check: "separation_of_duties",
    passed: separationOk,
    detail: separationOk
      ? "Execution actor is distinct from authorizer (or single-owner workspace)."
      : "Authorizer cannot self-execute their own authorization in a multi-member workspace.",
  });

  const opAllowedByPolicy = policy
    ? isPlanOperationAllowedByPolicy(operation.kind, operation.network, policy)
    : { ok: false, reason: "Missing workspace policy." };
  checks.push({
    check: "policy_operation_allowed",
    passed: opAllowedByPolicy.ok,
    detail: opAllowedByPolicy.reason,
  });

  const slippageLimit = policy && objective ? Math.min(policy.maxSlippageBps ?? 10_000, objective.maxSlippageBps) : -1;
  const slippageOk = Boolean(binding && slippageLimit >= 0 && binding.slippageBps <= slippageLimit);
  checks.push({
    check: "slippage_within_policy",
    passed: slippageOk,
    detail: slippageOk ? "Authorized slippage within policy and objective bounds." : "Slippage exceeds policy or objective limit.",
  });

  const walletOk = Boolean(
    wallet &&
      !wallet.disabledAt &&
      ["settlement", "funding"].includes(wallet.role) &&
      wallet.ownershipVerifiedAt &&
      wallet.network === operation.network
  );
  checks.push({
    check: "wallet_verified_and_enabled",
    passed: walletOk,
    detail: walletOk ? "Wallet is active, verified, and enabled." : "Wallet is missing, disabled, or unverified.",
  });

  // Capital availability check (verifies held reservation or fresh unreserved snapshot).
  const opInputAmt = BigInt(parseExactBaseUnits(operation.inputAmount, "inputAmount", true));
  const gasSpec = extractGasReserveSpec(operation);
  const gasSameAsset = gasSpec !== null && gasSpec.assetId === normalizeAssetId(operation.inputAssetId);
  const requiredPrimary = opInputAmt + (gasSameAsset ? BigInt(gasSpec!.amount) : ZERO);
  let capitalOk = false;
  let capitalDetail = "Insufficient unreserved capital.";

  if (state.allocRow) {
    const allocState = String(state.allocRow.state);
    const allocAmt = BigInt(String(state.allocRow.amount));
    const stateOk = allocState === "reserved" || allocState === "committed";
    const assetMatch =
      wallet &&
      state.allocRow.wallet_id === wallet.id &&
      state.allocRow.asset_id === normalizeAssetId(operation.inputAssetId);
    const snapOk =
      state.snapCoverage.snapAmount !== null &&
      BigInt(state.snapCoverage.snapAmount) - BigInt(state.snapCoverage.heldOther) >= allocAmt;
    const gasOk =
      !state.gasAllocRow ||
      ((state.gasAllocRow.state === "reserved" || state.gasAllocRow.state === "committed") &&
        state.gasSnapCoverage !== null &&
        state.gasSnapCoverage.snapAmount !== null &&
        BigInt(state.gasSnapCoverage.snapAmount) - BigInt(state.gasSnapCoverage.heldOther) >=
          BigInt(String(state.gasAllocRow.amount)));
    capitalOk = Boolean(stateOk && assetMatch && allocAmt >= requiredPrimary && snapOk && gasOk);
    capitalDetail = capitalOk
      ? "Reserved capital allocation and fresh balance snapshot verified."
      : !stateOk
        ? `Capital allocation is in non-submittable state '${allocState}'.`
        : !snapOk
          ? "Balance snapshot is missing/stale or no longer covers reserved allocation."
          : "Reserved allocation does not match operation requirements.";
  } else if (requiredPrimary === ZERO || state.upstreamCovered) {
    capitalOk = true;
    capitalDetail =
      requiredPrimary === ZERO
        ? "Operation requires zero direct capital reservation."
        : "Operation consumes capital reserved by an upstream plan operation.";
  } else if (state.snapCoverage.snapAmount !== null) {
    const avail = BigInt(state.snapCoverage.snapAmount) - BigInt(state.snapCoverage.heldOther);
    capitalOk = avail >= requiredPrimary;
    capitalDetail = capitalOk
      ? "Fresh unreserved balance covers operation requirement."
      : `Unreserved balance (${avail.toString()}) is below required (${requiredPrimary.toString()}).`;
  } else {
    capitalDetail = "No fresh balance observation within 5 minutes.";
  }
  checks.push({ check: "capital_available", passed: capitalOk, detail: capitalDetail });

  // Quote and evidence non-expiry check.
  const opExpOk = !operation.expiresAt || Date.parse(operation.expiresAt) > nowMs;
  const quoteExpIso = extractQuoteExpiryIso(operation);
  const quoteExpOk = !quoteExpIso || (!Number.isNaN(Date.parse(quoteExpIso)) && Date.parse(quoteExpIso) > nowMs);
  const badEv = state.evidenceRows.find((e) => {
    if (e.invalidated_at !== null || e.provider_revoked_at !== null || e.verification_status !== "valid") {
      return true;
    }
    if (e.expires_at !== null) {
      const expMs = e.expires_at instanceof Date ? e.expires_at.getTime() : Date.parse(String(e.expires_at));
      if (expMs <= nowMs) return true;
    }
    return false;
  });
  const quoteEvidenceOk = opExpOk && quoteExpOk && !badEv;
  checks.push({
    check: "quote_and_evidence_valid",
    passed: quoteEvidenceOk,
    detail: quoteEvidenceOk
      ? "Operation quote and linked evidence remain valid and unexpired."
      : badEv
        ? `Linked evidence ${badEv.id} is expired, revoked, or invalidated.`
        : "Operation quote or execution window has expired.",
  });

  // Recipient, contract allowlist, and binding scope checks.
  let scopeOk = false;
  let scopeDetail = "Operation violates authorization scope or allowlists.";
  if (binding) {
    const scopeProblems: string[] = [];
    if (!binding.approvedOperations.includes(operation.kind)) {
      scopeProblems.push(`operation kind '${operation.kind}' not in approvedOperations`);
    }
    if (!binding.approvedNetworks.includes(operation.network)) {
      scopeProblems.push(`network '${operation.network}' not in approvedNetworks`);
    }
    if (!binding.approvedAssets.includes(normalizeAssetId(operation.inputAssetId))) {
      scopeProblems.push(`inputAsset '${operation.inputAssetId}' not in approvedAssets`);
    }
    if (operation.outputAssetId && !binding.approvedAssets.includes(normalizeAssetId(operation.outputAssetId))) {
      scopeProblems.push(`outputAsset '${operation.outputAssetId}' not in approvedAssets`);
    }
    if (opInputAmt > BigInt(binding.maxInputAmount)) {
      scopeProblems.push(`inputAmount '${opInputAmt.toString()}' > maxInputAmount '${binding.maxInputAmount}'`);
    }
    if (BigInt(parseExactBaseUnits(operation.maxFeeUsdc, "maxFeeUsdc", true)) > BigInt(binding.maxTotalFeesUsdc)) {
      scopeProblems.push("operation fee exceeds maxTotalFeesUsdc");
    }

    const opRecipient = extractDeclaredRecipient(operation);
    const opSignersMap = isRecord(scopePayload.operationSigners) ? scopePayload.operationSigners : {};
    const knownPlanWallets = new Set(
      Object.values(opSignersMap)
        .filter((v): v is string => typeof v === "string")
        .map(normalizeAddressLoose)
    );
    if (opRecipient && opRecipient !== normalizeAddressLoose(binding.recipient) && !knownPlanWallets.has(opRecipient)) {
      scopeProblems.push(`recipient '${opRecipient}' != authorized recipient '${binding.recipient}'`);
    }

    const opContract = extractDeclaredContract(operation);
    if (opContract && !binding.approvedContracts.includes(opContract)) {
      scopeProblems.push(`contract '${opContract}' not in approvedContracts`);
    }

    scopeOk = scopeProblems.length === 0;
    scopeDetail = scopeOk
      ? "Operation matches binding scope, recipient, and contract allowlists."
      : `Scope violation: ${scopeProblems.join("; ")}.`;
  }
  checks.push({ check: "binding_scope_and_allowlists", passed: scopeOk, detail: scopeDetail });

  // Mode-specific signer authority verification.
  if (binding?.mode === "agent") {
    const signer = agentSigner();
    const hbarOk = normalizeAssetId(operation.inputAssetId) !== "HBAR" || opInputAmt <= AGENT_MAX_TINYBARS;
    const agentAllowedByPolicy = policy?.permissions?.allowAgentExecution !== false;
    const signerOk = Boolean(
      agentAllowedByPolicy &&
        operation.network === "hedera-testnet" &&
        signer &&
        signer.accountId === binding.signerAccount &&
        wallet &&
        wallet.address === signer.accountId &&
        hbarOk
    );
    checks.push({
      check: "agent_signer_authority",
      passed: signerOk,
      detail: signerOk
        ? `Dedicated testnet agent signer ${signer!.accountId} verified within ${AGENT_MAX_TINYBARS.toString()} tinybars.`
        : "Agent signer unavailable, mismatched, non-testnet, or HBAR exceeds AGENT_MAX_TINYBARS.",
    });
  } else if (binding?.mode === "wallet") {
    const opSigners = isRecord(scopePayload.operationSigners) ? scopePayload.operationSigners : {};
    const expectedOpSigner =
      typeof opSigners[operation.id] === "string"
        ? normalizeAddressLoose(opSigners[operation.id] as string)
        : normalizeAddressLoose(binding.signerAccount);
    const walletMatchesSigner = Boolean(wallet && normalizeAddressLoose(wallet.address) === expectedOpSigner);
    checks.push({
      check: "wallet_signer_authority",
      passed: walletMatchesSigner,
      detail: walletMatchesSigner
        ? `Wallet ${wallet!.address} matches authorized signer scope.`
        : "Wallet address does not match authorized signer account.",
    });

    if (input.signedTxBase64 !== undefined) {
      const cachedPubMap = isRecord(scopePayload.signerPublicKeys) ? scopePayload.signerPublicKeys : {};
      const cachedScopeKey = isRecord(cachedPubMap[expectedOpSigner])
        ? (cachedPubMap[expectedOpSigner] as { keyType?: string; publicKey?: string })
        : null;
      const cachedKey: { keyType: "ED25519" | "ECDSA_SECP256K1"; publicKey: string } | null =
        state.verifiedWalletKey &&
        (state.verifiedWalletKey.key_type === "ED25519" || state.verifiedWalletKey.key_type === "ECDSA_SECP256K1")
          ? { keyType: state.verifiedWalletKey.key_type, publicKey: state.verifiedWalletKey.public_key }
          : cachedScopeKey &&
              (cachedScopeKey.keyType === "ED25519" || cachedScopeKey.keyType === "ECDSA_SECP256K1") &&
              typeof cachedScopeKey.publicKey === "string"
            ? { keyType: cachedScopeKey.keyType, publicKey: cachedScopeKey.publicKey }
            : null;

      const txChecks = await verifyWalletSignedTx({
        network: operation.network,
        operationKind: operation.kind,
        operationInputAsset: operation.inputAssetId,
        operationInputAmount: operation.inputAmount,
        expectedEffects: operation.expectedEffects,
        settlementVerification: operation.settlementVerification,
        binding,
        signerAccount: expectedOpSigner,
        signedTxBase64: input.signedTxBase64,
        cachedKey,
      });
      checks.push(...txChecks);
    }
  }

  return {
    allowed: checks.every((c) => c.passed),
    checks,
    intentHash: computedHash,
  };
}

/**
 * Records an append-only submission attempt in `execution_submission_attempts` with an
 * atomically incrementing `attempt_number`. When `outcome === "submitted"`, increments
 * `execution_plan_operations.submission_count` and marks submission metadata.
 */
export async function recordSubmissionAttempt(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    planId: string;
    operationId: string;
    mode: "agent" | "wallet";
    signerAccount: string;
    intentHash: string;
    outcome: SubmissionAttemptRecord["outcome"];
    txReference?: string;
    errorCode?: string;
    errorMessage?: string;
    rawEvidence?: Record<string, unknown>;
  }
): Promise<SubmissionAttemptRecord> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validPlanId = requireUuid(input.planId, "plan");
  const validOpId = requireUuid(input.operationId, "operation");

  if (input.mode !== "agent" && input.mode !== "wallet") {
    throw new StoreError("invalid", "mode must be 'agent' or 'wallet'.");
  }
  const signerAccount = input.signerAccount.trim();
  if (!signerAccount) {
    throw new StoreError("invalid", "signerAccount is required.");
  }
  const intentHash = input.intentHash.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(intentHash)) {
    throw new StoreError("invalid", "intentHash must be a 64-character sha256 hex digest.");
  }
  if (!SUBMISSION_OUTCOMES.has(input.outcome)) {
    throw new StoreError("invalid", `Invalid submission outcome: ${String(input.outcome)}`);
  }
  if (input.rawEvidence !== undefined && !isRecord(input.rawEvidence)) {
    throw new StoreError("invalid", "rawEvidence must be a JSON object.");
  }

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWsId, WRITERS);

    const opRow = (
      await tx.query<{ id: string; plan_id: string }>(
        `select id, plan_id
         from execution_plan_operations
         where workspace_id = $1 and id = $2
         for update`,
        [validWsId, validOpId]
      )
    ).rows[0];
    if (!opRow) {
      throw new StoreError("not_found", "Execution plan operation not found in this workspace.");
    }
    if (opRow.plan_id !== validPlanId) {
      throw new StoreError("invalid", "Operation does not belong to the specified execution plan.");
    }

    const attemptRow = (
      await tx.query<{ next_attempt: number }>(
        `select coalesce(max(attempt_number), 0) + 1 as next_attempt
         from execution_submission_attempts
         where workspace_id = $1 and operation_id = $2`,
        [validWsId, validOpId]
      )
    ).rows[0];
    const attemptNumber = Number(attemptRow?.next_attempt ?? 1);

    const { rows } = await tx.query<Row>(
      `insert into execution_submission_attempts (
         workspace_id, plan_id, operation_id, attempt_number, mode,
         signer_account, intent_hash, tx_reference, outcome, error_code, error_message, raw_evidence
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       returning *`,
      [
        validWsId,
        validPlanId,
        validOpId,
        attemptNumber,
        input.mode,
        signerAccount,
        intentHash,
        input.txReference?.trim() || null,
        input.outcome,
        input.errorCode?.trim() || null,
        input.errorMessage?.trim() || null,
        JSON.stringify(input.rawEvidence ?? {}),
      ]
    );

    if (input.outcome === "submitted") {
      await tx.query(
        `update execution_plan_operations
         set submission_count = submission_count + 1,
             tx_reference = coalesce($3, tx_reference),
             submitted_at = coalesce(submitted_at, now()),
             updated_at = now()
         where workspace_id = $1 and id = $2`,
        [validWsId, validOpId, input.txReference?.trim() || null]
      );
    }

    return toRecord<SubmissionAttemptRecord>(rows[0]);
  });
}
