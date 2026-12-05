import "server-only";
import { createHash } from "node:crypto";
import { HEDERA_NETWORKS } from "@/lib/networks";
import { decimalToBaseUnits, type ObjectiveConstraints, type ObjectiveStatus, type StoredFinancialObjective } from "@/lib/objectives";
import type { StoredTreasuryObligation } from "@/lib/treasury-management";
import type { StoredTrustProvider } from "@/lib/trust-center";
import {
  APPROVERS,
  StoreError,
  WRITERS,
  requireRole,
  toRecord,
  transaction,
  type Database,
  type Tx,
} from "@/lib/server/db";
import type {
  AuditRecord,
  AuditRecordType,
  BaseUnits,
  CapitalAllocationRecord,
  ExecutionOperationRecord,
  FinancialEnvironment,
  FinancialPolicyRecord,
  NetworkId,
  ObjectiveRecord,
  WorkspaceRecord,
} from "@/types/finance";
import type { DisplayCurrency, FinancialPolicy, SettlementAsset, TreasuryWorkspace } from "@/types/onboarding";

type Row = Record<string, unknown>;

const read = (db: Database, userId: string | null, text: string, params: unknown[]) =>
  transaction(db, userId, async (tx) => (await tx.query<Row>(text, params)).rows);

/** Fresh observations only: an older snapshot can no longer authorize a reservation. */
const SNAPSHOT_MAX_AGE = "5 minutes";

const usdc = (value: number | undefined): string | null => {
  if (value === undefined) return null;
  const units = Number.isFinite(value) ? usdcFromNumber(value) : null;
  if (units === null) throw new StoreError("invalid", "USDC amounts must be non-negative decimals.");
  return units.toString();
};

/** Policy floats are rounded to the nearest USDC base unit (0.1 + 0.2 becomes exactly 300000). */
const usdcFromNumber = (value: number) => decimalToBaseUnits(value.toFixed(6), 6);

/** Base-unit inputs must be plain digit strings (no signs, decimals or exponents). */
const units = (value: string): string => {
  if (!/^\d+$/.test(value)) throw new StoreError("invalid", "Amounts must be integer base-unit strings.");
  return value;
};

const settlementNetwork = (environment: FinancialEnvironment) => HEDERA_NETWORKS[environment === "mainnet" ? "mainnet" : "testnet"];
const assetId = (network: NetworkId, asset: SettlementAsset) =>
  asset === "HBAR" ? "HBAR" : HEDERA_NETWORKS[network === "hedera-mainnet" ? "mainnet" : "testnet"].usdcAsset.identifier;

// Identity and workspaces --------------------------------------------------------------------------------------

/** Phase 04.03 calls this after verifying a public identity (e.g. a signed wallet challenge). */
export async function ensureUser(db: Database, identityRef: string): Promise<string> {
  const rows = await read(db, null, "select axiom_private.ensure_user($1) as id", [identityRef]);
  return rows[0].id as string;
}

export interface WorkspaceInput {
  name: string;
  environment: FinancialEnvironment;
  settlementAccountId: string | null;
  settlementAsset: SettlementAsset;
  displayCurrency?: DisplayCurrency;
  policy: FinancialPolicy;
}

async function insertWorkspace(tx: Tx, ownerId: string, input: WorkspaceInput, importRef: string | null) {
  const { rows } = await tx.query<Row>(
    `insert into workspaces (owner_id, name, environment, settlement_network, settlement_account_id, settlement_asset, display_currency, import_ref)
     values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (owner_id, import_ref) do nothing returning *`,
    [ownerId, input.name.trim(), input.environment, settlementNetwork(input.environment).id, input.settlementAccountId,
      input.settlementAsset, input.displayCurrency ?? "USD", importRef]
  );
  if (rows[0]) {
    await tx.query("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')", [rows[0].id, ownerId]);
    await insertPolicy(tx, rows[0].id as string, ownerId, input.policy);
  }
  return rows[0];
}

/** Creates the workspace, its owner membership and policy version 1 atomically. */
export function createWorkspace(db: Database, userId: string, input: WorkspaceInput): Promise<WorkspaceRecord> {
  return transaction(db, userId, async (tx) => toRecord<WorkspaceRecord>(await insertWorkspace(tx, userId, input, null)));
}

export async function listWorkspaces(db: Database, userId: string): Promise<(WorkspaceRecord & { role: string })[]> {
  const rows = await read(
    db,
    userId,
    `select w.*, m.role from workspaces w join workspace_members m on m.workspace_id = w.id
     where m.user_id = $1 order by w.created_at`,
    [userId]
  );
  return rows.map((r) => toRecord(r));
}

// Policies -----------------------------------------------------------------------------------------------------

async function insertPolicy(tx: Tx, workspaceId: string, userId: string, p: FinancialPolicy) {
  const permissions = {
    allowCrossChainFunding: p.allowCrossChainFunding,
    allowMixedFunding: p.allowMixedFunding,
    allowUniswapSourcing: p.allowUniswapSourcing,
    allowX402Evidence: p.allowX402Evidence,
    delegatedExecutionRequested: p.delegatedExecutionRequested,
    executionPaused: p.executionPaused,
    paidEvidencePaused: p.paidEvidencePaused,
  };
  const { rows } = await tx.query<Row>(
    `insert into financial_policies (workspace_id, version, max_per_operation_usdc, max_daily_spend_usdc,
       max_capital_expenditure_usdc, max_execution_cost_usdc, max_intelligence_budget_usdc, min_treasury_reserve_usdc,
       max_slippage_bps, require_human_approval, allowed_networks, allowed_operations, permissions, bound_account_id, created_by)
     select $1, coalesce(max(version), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
     from financial_policies where workspace_id = $1 returning *`,
    [workspaceId, usdc(p.maxPerOperationUsdc), usdc(p.maxDailySpendUsdc), usdc(p.maxCapitalExpenditureUsdc),
      usdc(p.maxExecutionCostUsdc), usdc(p.maxIntelligenceBudgetUsdc), usdc(p.minTreasuryReserveUsdc), p.maxSlippageBps ?? null,
      p.requireHumanApproval, p.allowedExecutionNetworks, p.allowedOperations, JSON.stringify(permissions), p.boundAccountId, userId]
  );
  return toRecord<FinancialPolicyRecord>(rows[0]);
}

/** Policies are never edited: each change is a new version. Concurrent writers get a conflict, not an overwrite. */
export function createPolicyVersion(db: Database, userId: string, workspaceId: string, policy: FinancialPolicy) {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, APPROVERS);
    return insertPolicy(tx, workspaceId, userId, policy);
  });
}

// Objectives ---------------------------------------------------------------------------------------------------

export interface ObjectiveInput {
  name: string;
  description?: string;
  destinationAccountId: string;
  asset: SettlementAsset;
  targetAmount: BaseUnits;
  deadline: string;
  constraints: ObjectiveConstraints;
  status?: "draft" | "created";
}

async function insertObjective(tx: Tx, workspaceId: string, network: NetworkId, o: ObjectiveInput, status: ObjectiveStatus, importRef: string | null) {
  const { maxExecutionCostUsdc, maxIntelligenceBudgetUsdc, maxCapitalExpenditureUsdc, minTreasuryReserveUsdc, maxSlippageBps, ...rest } = o.constraints;
  const { rows } = await tx.query<Row>(
    `insert into objectives (workspace_id, network, name, description, destination_account_id, asset_id, target_amount, deadline,
       max_execution_cost_usdc, max_intelligence_budget_usdc, max_capital_expenditure_usdc, min_treasury_reserve_usdc,
       max_slippage_bps, constraints, status, import_ref)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ${importRef ? "on conflict do nothing" : ""} returning *`,
    [workspaceId, network, o.name.trim(), o.description ?? "", o.destinationAccountId, assetId(network, o.asset), units(o.targetAmount),
      o.deadline, usdc(maxExecutionCostUsdc), usdc(maxIntelligenceBudgetUsdc), usdc(maxCapitalExpenditureUsdc),
      usdc(minTreasuryReserveUsdc), maxSlippageBps, JSON.stringify(rest), status, importRef]
  );
  return rows[0];
}

/** Duplicate live objectives (same name, asset, amount and deadline minute) are rejected by the database. */
export function createObjective(db: Database, userId: string, workspaceId: string, input: ObjectiveInput): Promise<ObjectiveRecord> {
  if (!(Date.parse(input.deadline) > Date.now())) return Promise.reject(new StoreError("invalid", "Deadline must be in the future."));
  return transaction(db, userId, async (tx) => {
    const ws = await requireRole(tx, userId, workspaceId, WRITERS);
    return toRecord(await insertObjective(tx, workspaceId, ws.settlement_network, input, input.status ?? "created", null));
  });
}

export async function listObjectives(db: Database, userId: string, workspaceId: string): Promise<ObjectiveRecord[]> {
  const rows = await read(
    db,
    userId,
    `select o.* from objectives o join workspace_members m on m.workspace_id = o.workspace_id and m.user_id = $2
     where o.workspace_id = $1 order by o.deadline`,
    [workspaceId, userId]
  );
  return rows.map((r) => toRecord(r));
}

const OBJECTIVE_FLOW: Record<ObjectiveStatus, ObjectiveStatus[]> = {
  draft: ["created", "cancelled"],
  created: ["investigating", "cancelled"],
  investigating: ["planning", "failed", "cancelled"],
  planning: ["verifying", "failed", "cancelled"],
  verifying: ["awaiting_authorization", "planning", "failed", "cancelled"],
  awaiting_authorization: ["executing", "planning", "cancelled"],
  executing: ["completed", "recovering", "failed"],
  recovering: ["executing", "completed", "failed"],
  completed: [],
  failed: [],
  cancelled: [],
};

/** Conditional update: concurrent or out-of-order transitions fail instead of overwriting. */
export function transitionObjective(db: Database, userId: string, workspaceId: string, objectiveId: string, to: ObjectiveStatus) {
  const from = (Object.keys(OBJECTIVE_FLOW) as ObjectiveStatus[]).filter((s) => OBJECTIVE_FLOW[s].includes(to));
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const { rows } = await tx.query<Row>(
      `update objectives set status = $3, updated_at = now()
       where workspace_id = $1 and id = $2 and status = any($4) returning *`,
      [workspaceId, objectiveId, to, from]
    );
    if (!rows[0]) throw new StoreError("conflict", `Objective cannot move to ${to} from its current status.`);
    return toRecord<ObjectiveRecord>(rows[0]);
  });
}

// Capital ------------------------------------------------------------------------------------------------------

export interface ReservationInput {
  walletId: string;
  assetId: string;
  amount: BaseUnits;
  obligationId?: string;
  objectiveId?: string;
}

/**
 * Reserves capital against the latest observed balance minus capital already held (reserved, committed,
 * in flight, or finalized after that observation). The wallet row lock serializes concurrent reservations.
 */
export function reserveCapital(db: Database, userId: string, workspaceId: string, r: ReservationInput) {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const wallet = await tx.query("select 1 from wallets where workspace_id = $1 and id = $2 for update", [workspaceId, r.walletId]);
    if (!wallet.rows[0]) throw new StoreError("not_found", "Wallet not found in this workspace.");
    const snap = await tx.query<{ fresh: boolean }>(
      `select observed_at > now() - $3::interval as fresh from asset_snapshots
       where wallet_id = $1 and asset_id = $2 order by observed_at desc limit 1`,
      [r.walletId, r.assetId, SNAPSHOT_MAX_AGE]
    );
    if (!snap.rows[0]?.fresh) throw new StoreError("conflict", `No balance observation within ${SNAPSHOT_MAX_AGE}; refresh balances first.`);
    const { rows } = await tx.query<Row>(
      `with snap as (
         select amount, observed_at from asset_snapshots where wallet_id = $2 and asset_id = $3 order by observed_at desc limit 1
       ), held as (
         select coalesce(sum(a.amount), 0) as total from capital_allocations a, snap
         where a.wallet_id = $2 and a.asset_id = $3
           and (a.state in ('reserved', 'committed', 'in_flight') or (a.state = 'finalized' and a.updated_at >= snap.observed_at))
       )
       insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, obligation_id, objective_id)
       select $1, w.id, w.network, $3, $4::numeric, 'reserved', $5, $6 from wallets w, snap, held
       where w.id = $2 and snap.amount >= held.total + $4::numeric returning *`,
      [workspaceId, r.walletId, r.assetId, units(r.amount), r.obligationId ?? null, r.objectiveId ?? null]
    );
    if (!rows[0]) throw new StoreError("conflict", "Reservation exceeds the latest observed balance.");
    return toRecord<CapitalAllocationRecord>(rows[0]);
  });
}

// Execution ----------------------------------------------------------------------------------------------------

export type OperationInput = Pick<ExecutionOperationRecord,
  "executionId" | "walletId" | "network" | "sequence" | "kind" | "assetId" | "amount" | "idempotencyKey"> &
  Partial<Pick<ExecutionOperationRecord, "feeAssetId" | "feeAmount">>;

/**
 * Idempotent: replaying the same key returns the original record; reusing a key for a different operation conflicts.
 * The untargeted ON CONFLICT matters: concurrent replays can collide on (execution_id, sequence) before the key index.
 */
export function recordExecutionOperation(db: Database, userId: string, workspaceId: string, op: OperationInput) {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const inserted = await tx.query<Row>(
      `insert into execution_operations (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount,
         fee_asset_id, fee_amount, idempotency_key)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict do nothing returning *`,
      [workspaceId, op.executionId, op.walletId, op.network, op.sequence, op.kind, op.assetId, units(op.amount),
        op.feeAssetId ?? null, op.feeAmount ? units(op.feeAmount) : null, op.idempotencyKey]
    );
    const row = inserted.rows[0] ??
      (await tx.query<Row>("select * from execution_operations where workspace_id = $1 and idempotency_key = $2", [workspaceId, op.idempotencyKey])).rows[0];
    if (!row) throw new StoreError("conflict", "Another operation already holds this execution sequence.");
    const record = toRecord<ExecutionOperationRecord>(row);
    const same = record.executionId === op.executionId && record.sequence === op.sequence && record.kind === op.kind &&
      record.network === op.network && record.assetId === op.assetId && BigInt(record.amount) === BigInt(op.amount);
    if (!same) throw new StoreError("conflict", "Idempotency key was already used for a different operation.");
    return record;
  });
}

// Audit --------------------------------------------------------------------------------------------------------

/** Deterministic JSON (sorted keys, undefined dropped) used for record hashes and future HCS messages. */
export const canonicalJson = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonicalJson).join(",")}]`
    : value !== null && typeof value === "object"
      ? `{${Object.entries(value)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
          .join(",")}}`
      : JSON.stringify(value);

type HashedFields = Pick<AuditRecord, "workspaceId" | "sequence" | "objectiveId" | "recordType" | "payload" | "previousHash" | "createdAt">;

export const auditRecordHash = (r: HashedFields) =>
  createHash("sha256")
    .update(canonicalJson({ v: 1, workspaceId: r.workspaceId, sequence: String(r.sequence), objectiveId: r.objectiveId,
      recordType: r.recordType, payload: r.payload, previousHash: r.previousHash, createdAt: r.createdAt }))
    .digest("hex");

/** Appends to the workspace's hash chain. Money in payloads must be base-unit strings, never floats. */
export function appendAuditRecord(db: Database, userId: string, workspaceId: string,
  input: { recordType: AuditRecordType; payload: unknown; objectiveId?: string }) {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    await tx.query("select 1 from workspaces where id = $1 for update", [workspaceId]);
    const last = (await tx.query<Row>(
      "select sequence, record_hash from audit_records where workspace_id = $1 order by sequence desc limit 1", [workspaceId]
    )).rows[0];
    const fields: HashedFields = {
      workspaceId,
      sequence: (BigInt((last?.sequence as string | undefined) ?? 0) + BigInt(1)).toString(),
      objectiveId: input.objectiveId ?? null,
      recordType: input.recordType,
      payload: input.payload,
      previousHash: (last?.record_hash as string | undefined) ?? null,
      createdAt: new Date().toISOString(),
    };
    const { rows } = await tx.query<Row>(
      `insert into audit_records (workspace_id, sequence, objective_id, record_type, payload, previous_hash, record_hash, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
      [workspaceId, fields.sequence, fields.objectiveId, fields.recordType, JSON.stringify(fields.payload),
        fields.previousHash, auditRecordHash(fields), fields.createdAt]
    );
    return toRecord<AuditRecord>(rows[0]);
  });
}

// Evidence dependencies ----------------------------------------------------------------------------------------

/** Unexecuted strategies on open objectives that depend on evidence that is no longer currently valid. */
export async function findDecisionsAffectedByEvidence(db: Database, userId: string, workspaceId: string) {
  const rows = await read(
    db,
    userId,
    `select s.id as strategy_id, s.objective_id, v.id as evidence_id, v.original_status, v.current_status
     from strategies s
     join workspace_members m on m.workspace_id = s.workspace_id and m.user_id = $2
     join objectives o on o.id = s.objective_id
     join strategy_evidence se on se.strategy_id = s.id
     join evidence_validity v on v.id = se.evidence_id
     where s.workspace_id = $1 and v.current_status <> 'valid'
       and o.status not in ('completed', 'failed', 'cancelled')
       and not exists (select 1 from executions x where x.strategy_id = s.id and x.status not in ('failed', 'cancelled'))
     order by s.objective_id, s.id`,
    [workspaceId, userId]
  );
  return rows.map((r) => toRecord<{ strategyId: string; objectiveId: string; evidenceId: string; originalStatus: string; currentStatus: string }>(r));
}

// Local storage import -----------------------------------------------------------------------------------------

export interface LocalWorkspaceExport {
  workspace: TreasuryWorkspace;
  objectives?: StoredFinancialObjective[];
  obligations?: StoredTreasuryObligation[];
  providers?: StoredTrustProvider[];
}

// Without an execution backend, any later local status is unverified, so it re-enters the lifecycle as created.
const IMPORTABLE_STATUS: ObjectiveStatus[] = ["draft", "created", "cancelled"];
const PROVIDER_AUTH = { Authorized: "authorized", Restricted: "restricted", Revoked: "pending", "Pending Authorization": "pending" } as const;

/**
 * Imports genuine (wallet-mode) records created in browser storage. Idempotent by local ID; demo data and records
 * from other workspaces or environments are ignored, and invalid records are skipped without aborting the import.
 * ENS resolutions are imported as pending because the server has not verified them.
 */
export function importLocalWorkspace(db: Database, userId: string, local: LocalWorkspaceExport) {
  const { workspace: w } = local;
  if (w?.mode !== "wallet") return Promise.reject(new StoreError("invalid", "Demo workspaces are simulations and are not imported."));
  const mine = <T extends { workspaceId: string; mode: string; environment: string }>(items: T[] = []) =>
    items.filter((i) => i.workspaceId === w.id && i.mode === "wallet" && i.environment === w.environment);

  return transaction(db, userId, async (tx) => {
    const ws = (await insertWorkspace(tx, userId, { name: w.name, environment: w.environment, settlementAccountId: w.settlementAccountId,
      settlementAsset: w.defaultSettlementAsset, displayCurrency: w.displayCurrency, policy: w.policy }, w.id)) ??
      (await tx.query<Row>("select * from workspaces where owner_id = $1 and import_ref = $2", [userId, w.id])).rows[0];
    const workspaceId = ws.id as string;
    const network = ws.settlement_network as NetworkId;
    const counts = { imported: 0, existing: 0, skipped: 0 };
    const attempt = async (insert: () => Promise<unknown>) => {
      await tx.query("savepoint item");
      try {
        counts[(await insert()) ? "imported" : "existing"]++;
        await tx.query("release savepoint item");
      } catch {
        await tx.query("rollback to savepoint item");
        counts.skipped++;
      }
    };

    for (const o of mine(local.objectives)) {
      await attempt(() => insertObjective(tx, workspaceId, network, { name: o.name, description: o.description,
        destinationAccountId: o.settlementAccountId, asset: o.asset, targetAmount: o.targetAmountBaseUnits, deadline: o.deadlineIso,
        constraints: o.constraints }, IMPORTABLE_STATUS.includes(o.status) ? o.status : "created", o.id));
    }
    for (const o of mine(local.obligations)) {
      await attempt(async () => (await tx.query(
        `insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status, import_ref)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing returning id`,
        [workspaceId, network, o.name.trim(), assetId(network, o.asset), units(o.amountBaseUnits), o.destinationAccountId, o.deadlineIso, o.status, o.id]
      )).rows[0]);
    }
    for (const p of mine(local.providers)) {
      await attempt(async () => (await tx.query(
        `insert into evidence_providers (workspace_id, ens_name, resolved_address, service_category, endpoint, authorization_scope,
           authorization_status, max_price_usdc, revoked_at, import_ref)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict do nothing returning id`,
        [workspaceId, p.ensName.trim().toLowerCase(), p.resolvedAddress?.toLowerCase() ?? null, p.serviceCategory, p.supportedEndpoint,
          p.authorizationScope, PROVIDER_AUTH[p.authorizationStatus] ?? "pending", usdc(p.maxPurchasePriceUsdc),
          p.authorizationStatus === "Revoked" ? p.updatedAt : null, p.id]
      )).rows[0]);
    }
    return { workspace: toRecord<WorkspaceRecord>(ws), ...counts };
  });
}
