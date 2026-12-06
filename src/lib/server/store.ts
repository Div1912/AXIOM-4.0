import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { PublicKey } from "@hiero-ledger/sdk";
import { isAddress } from "viem";
import { HEDERA_NETWORKS, isValidHederaAccountId } from "@/lib/networks";
import { decimalToBaseUnits, extractObjectiveFromPrompt, type ObjectiveConstraints, type ObjectiveStatus, type StoredFinancialObjective } from "@/lib/objectives";
import type { StoredTreasuryObligation } from "@/lib/treasury-management";
import type { StoredTrustProvider } from "@/lib/trust-center";
import {
  ALL_MEMBERS,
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
import { agentSigner } from "@/lib/server/hedera";
import type {
  AgentEventRecord,
  AuditRecord,
  AuditRecordType,
  BaseUnits,
  CapitalAllocationRecord,
  ExecutionOperationRecord,
  FinancialEnvironment,
  FinancialPolicyRecord,
  NetworkId,
  ObjectiveRecord,
  ObligationRecord,
  VerifiedWalletRecord,
  WalletRecord,
  WorkspaceRecord,
} from "@/types/finance";
import type { DisplayCurrency, FinancialPolicy, SettlementAsset, TreasuryWorkspace } from "@/types/onboarding";

type Row = Record<string, unknown>;

const read = (db: Database, userId: string | null, text: string, params: unknown[]) =>
  transaction(db, userId, async (tx) => (await tx.query<Row>(text, params)).rows);

/** Fresh observations only: an older snapshot can no longer authorize a reservation. */
const SNAPSHOT_MAX_AGE = "5 minutes";

const usdc = (value: number | undefined, allowSubMicroToZero = false): string | null => {
  if (value === undefined) return null;
  const units = Number.isFinite(value) ? usdcFromNumber(value, allowSubMicroToZero) : null;
  if (units === null) throw new StoreError("invalid", "USDC amounts must be non-negative decimals.");
  return units.toString();
};

/** Policy floats are rounded to the nearest USDC base unit (0.1 + 0.2 becomes exactly 300000). */
const usdcFromNumber = (value: number, allowSubMicroToZero = false): string | null => {
  if (!Number.isFinite(value) || value < 0) return null;
  const converted = decimalToBaseUnits(value.toFixed(6), 6);
  if (converted === null) return null;
  if (!allowSubMicroToZero && value > 0 && BigInt(converted) <= BigInt(0)) {
    throw new StoreError(
      "invalid",
      "Positive USDC amounts must be at least 0.000001 USDC (1 base unit) and cannot truncate to 0."
    );
  }
  return converted.toString();
};

/** Base-unit inputs must be plain digit strings (no signs, decimals or exponents). */
const units = (value: string): string => {
  if (!/^\d+$/.test(value)) throw new StoreError("invalid", "Amounts must be integer base-unit strings.");
  return value;
};

const settlementNetwork = (environment: FinancialEnvironment) => HEDERA_NETWORKS[environment === "mainnet" ? "mainnet" : "testnet"];
const assetId = (network: NetworkId, asset: SettlementAsset) =>
  asset === "HBAR" ? "HBAR" : HEDERA_NETWORKS[network === "hedera-mainnet" ? "mainnet" : "testnet"].usdcAsset.identifier;
const networkMatchesEnvironment = (network: NetworkId, environment: FinancialEnvironment) =>
  (network === "hedera-mainnet" || network === "unichain-mainnet") === (environment === "mainnet");

async function recordAgentEvent(
  tx: Tx,
  workspaceId: string,
  input: {
    objectiveId?: string | null;
    stage: AgentEventRecord["stage"];
    eventType: string;
    entityType?: AgentEventRecord["entityType"];
    entityId?: string | null;
    detail?: Record<string, unknown>;
  }
) {
  await tx.query(
    `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      workspaceId,
      input.objectiveId ?? null,
      input.stage,
      input.eventType,
      input.entityType ?? null,
      input.entityId ?? null,
      JSON.stringify(input.detail ?? {}),
    ]
  );
}

export async function appendAuditInTx(
  tx: Tx,
  workspaceId: string,
  input: { recordType: AuditRecordType; payload: unknown; objectiveId?: string | null }
): Promise<AuditRecord> {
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
}

// Identity and workspaces --------------------------------------------------------------------------------------

const ensuredUsersByDb = new WeakMap<Database, { resolved: Map<string, string>; inflight: Map<string, Promise<string>> }>();
const MAX_ENSURED_USER_CACHE = 5_000;

/** Maps a verified identity (Supabase Auth or Hedera ref) to its single AXIOM user; repeated calls never duplicate it. */
export async function ensureUser(db: Database, identityRef: string): Promise<string> {
  let entry = ensuredUsersByDb.get(db);
  if (!entry) {
    entry = { resolved: new Map(), inflight: new Map() };
    ensuredUsersByDb.set(db, entry);
  }
  const cached = entry.resolved.get(identityRef);
  if (cached) return cached;

  const existing = entry.inflight.get(identityRef);
  if (existing) return existing;

  const promise = read(db, null, "select axiom_private.ensure_user($1) as id", [identityRef])
    .then((rows) => {
      const id = rows[0].id as string;
      if (entry.resolved.size >= MAX_ENSURED_USER_CACHE) entry.resolved.clear();
      entry.resolved.set(identityRef, id);
      return id;
    })
    .finally(() => {
      entry.inflight.delete(identityRef);
    });
  entry.inflight.set(identityRef, promise);
  return promise;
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

/** Authorized workspace selection: non-members and unknown IDs get the same forbidden answer. */
export function getWorkspace(db: Database, userId: string, workspaceId: string) {
  return transaction(db, userId, async (tx) => {
    const { role } = await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const { rows } = await tx.query<Row>("select * from workspaces where id = $1", [workspaceId]);
    return { ...toRecord<WorkspaceRecord>(rows[0]), role };
  });
}

/** Updates mutable workspace metadata (owner only; environment and settlement network stay immutable). */
export function updateWorkspace(
  db: Database,
  userId: string,
  workspaceId: string,
  patch: { name?: string; settlementAsset?: SettlementAsset; displayCurrency?: DisplayCurrency }
): Promise<WorkspaceRecord> {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ["owner"]);
    const current = (await tx.query<Row>("select * from workspaces where id = $1 for update", [workspaceId])).rows[0];
    if (!current) throw new StoreError("not_found", "Workspace not found.");
    const nextName = patch.name !== undefined ? patch.name.trim() : (current.name as string);
    if (nextName.length < 2 || nextName.length > 120) {
      throw new StoreError("invalid", "Workspace name must be between 2 and 120 characters.");
    }
    const nextAsset = patch.settlementAsset ?? (current.settlement_asset as SettlementAsset);
    if (nextAsset !== "USDC" && nextAsset !== "HBAR") {
      throw new StoreError("invalid", "Unsupported settlement asset.");
    }
    const nextCurrency = patch.displayCurrency ?? (current.display_currency as DisplayCurrency);
    if (!["USD", "EUR", "GBP"].includes(nextCurrency)) {
      throw new StoreError("invalid", "Unsupported display currency.");
    }
    const { rows } = await tx.query<Row>(
      `update workspaces set name = $2, settlement_asset = $3, display_currency = $4, updated_at = now()
       where id = $1 returning *`,
      [workspaceId, nextName, nextAsset, nextCurrency]
    );
    await recordAgentEvent(tx, workspaceId, {
      stage: "verify",
      eventType: "workspace_updated",
      detail: { name: nextName, settlementAsset: nextAsset, displayCurrency: nextCurrency },
    });
    return toRecord<WorkspaceRecord>(rows[0]);
  });
}

const usdcValue = (v: unknown) => (v === null || v === undefined ? undefined : Number(v) / 1e6);

/** Genuine workspaces in the browser's shape with their latest policy, so returning users skip onboarding. */
export async function restorableWorkspaces(db: Database, userId: string): Promise<TreasuryWorkspace[]> {
  const rows = await read(
    db,
    userId,
    `select w.*, to_jsonb(p) as policy from workspaces w join workspace_members m on m.workspace_id = w.id and m.user_id = $1
     cross join lateral (select * from financial_policies where workspace_id = w.id order by version desc limit 1) p
     where w.environment <> 'demo' order by w.created_at`,
    [userId]
  );
  return rows.map((r) => {
    const p = r.policy as Row;
    return {
      id: (r.import_ref ?? r.id) as string,
      name: r.name as string,
      environment: r.environment as TreasuryWorkspace["environment"],
      settlementNetwork: "hedera",
      settlementAccountId: r.settlement_account_id as string,
      defaultSettlementAsset: r.settlement_asset as SettlementAsset,
      displayCurrency: r.display_currency as DisplayCurrency,
      mode: "wallet",
      policy: {
        ...(p.permissions as Partial<FinancialPolicy>),
        maxPerOperationUsdc: Number(p.max_per_operation_usdc) / 1e6,
        maxDailySpendUsdc: Number(p.max_daily_spend_usdc) / 1e6,
        maxCapitalExpenditureUsdc: usdcValue(p.max_capital_expenditure_usdc),
        maxExecutionCostUsdc: usdcValue(p.max_execution_cost_usdc),
        maxIntelligenceBudgetUsdc: Number(p.max_intelligence_budget_usdc) / 1e6,
        minTreasuryReserveUsdc: usdcValue(p.min_treasury_reserve_usdc),
        maxSlippageBps: (p.max_slippage_bps as number | null) ?? undefined,
        requireHumanApproval: p.require_human_approval as boolean,
        allowedExecutionNetworks: p.allowed_networks as FinancialPolicy["allowedExecutionNetworks"],
        allowedOperations: p.allowed_operations as FinancialPolicy["allowedOperations"],
        allowCrossChainFunding: Boolean((p.permissions as Row).allowCrossChainFunding),
        boundAccountId: p.bound_account_id as string | null,
      },
      completedOnboarding: true,
      createdAt: (r.created_at as Date).toISOString(),
      updatedAt: (r.updated_at as Date).toISOString(),
    };
  });
}

// Wallet ownership ---------------------------------------------------------------------------------------------

const CHALLENGE_TTL_MS = 5 * 60_000;
const SUPPORTED_KEYS = ["ED25519", "ECDSA_SECP256K1"];
export type AccountKey = { _type: string; key: string } | null;

/** Current account key from the Mirror Node for the challenge's own network; never a client-supplied key. */
export async function mirrorAccountKey(network: NetworkId, accountId: string): Promise<AccountKey> {
  const base = HEDERA_NETWORKS[network === "hedera-mainnet" ? "mainnet" : "testnet"].rpcOrMirrorUrl.replace(/\/$/, "");
  const res = await fetch(`${base}/api/v1/accounts/${accountId}`, { signal: AbortSignal.timeout(5000), cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new StoreError("unavailable", "Hedera Mirror Node could not confirm the account key.");
  const account = (await res.json()) as { deleted?: boolean; key?: AccountKey };
  return account.deleted ? null : (account.key ?? null);
}

/** Issues a random, single-use challenge bound to this user, network, account and domain (max 5 per 10 minutes). */
export async function createWalletChallenge(db: Database, userId: string, input: { network: string; accountId: string; domain: string }) {
  if (!["hedera-testnet", "hedera-mainnet"].includes(input.network) || !isValidHederaAccountId(input.accountId)) {
    throw new StoreError("invalid", "A Hedera network and account ID (0.0.x) are required.");
  }
  const issued = new Date();
  const expires = new Date(issued.getTime() + CHALLENGE_TTL_MS);
  const message = [
    `${input.domain} asks you to prove ownership of Hedera account ${input.accountId} on ${input.network}.`,
    "Signing authorizes no transaction and grants no spending permission.",
    `Nonce: ${randomBytes(16).toString("hex")}`,
    `Issued At: ${issued.toISOString()}`,
    `Expiration Time: ${expires.toISOString()}`,
  ].join("\n");
  const rows = await transaction(db, userId, async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtext($1))", [userId]);
    return (await tx.query<Row>(
      `insert into wallet_challenges (user_id, network, account_id, message, expires_at)
       select $1, $2, $3, $4, $5 where (select count(*) from wallet_challenges where user_id = $1 and created_at > now() - interval '10 minutes') < 5
       returning id, message, expires_at`,
      [userId, input.network, input.accountId.trim(), message, expires]
    )).rows;
  });
  if (!rows[0]) throw new StoreError("rate_limited", "Too many verification requests; try again in a few minutes.");
  return toRecord<{ id: string; message: string; expiresAt: string }>(rows[0]);
}

/**
 * Consumes the challenge atomically before checking the signature (so it is single-use either way), then verifies
 * it against the account's current single ED25519 or ECDSA key. Key lists and threshold keys are rejected.
 */
export async function verifyWalletChallenge(db: Database, userId: string, input: { challengeId: string; signature: string },
  accountKey: (network: NetworkId, accountId: string) => Promise<AccountKey> = mirrorAccountKey) {
  if (!/^[0-9a-f]{128}$/i.test(input.signature)) throw new StoreError("invalid", "Signature must be 64 bytes of hex.");
  const [challenge] = await read(db, userId,
    `update wallet_challenges set consumed_at = now()
     where id = $1 and user_id = $2 and consumed_at is null and expires_at > now() returning network, account_id, message`,
    [input.challengeId, userId]);
  if (!challenge) throw new StoreError("invalid", "Challenge expired or already used; request a new one.");
  const { network, account_id: accountId, message } = challenge as { network: NetworkId; account_id: string; message: string };

  const key = await accountKey(network, accountId);
  if (!key || !SUPPORTED_KEYS.includes(key._type)) throw new StoreError("invalid", "Account not found, or not a single ED25519 or ECDSA key account.");
  const publicKey = key._type === "ED25519" ? PublicKey.fromStringED25519(key.key) : PublicKey.fromStringECDSA(key.key);
  const signed = Buffer.from(`\x19Hedera Signed Message:\n${message.length}${message}`);
  if (!publicKey.verify(signed, Buffer.from(input.signature, "hex"))) throw new StoreError("invalid", "Signature does not match the account key.");

  return transaction(db, userId, async (tx) => {
    const params = [network, accountId, userId, key._type, key.key.toLowerCase()];
    const row = (await tx.query<Row>(
      `update verified_wallets set key_type = $4, public_key = $5, verified_at = now()
       where network = $1 and account_id = $2 and user_id = $3 returning *`, params)).rows[0] ??
      (await tx.query<Row>(
        `insert into verified_wallets (network, account_id, user_id, key_type, public_key) values ($1, $2, $3, $4, $5)
         on conflict do nothing returning *`, params)).rows[0];
    if (!row) throw new StoreError("conflict", "This wallet is already verified by another account.");
    return toRecord<VerifiedWalletRecord>(row);
  });
}

export async function listVerifiedWallets(db: Database, userId: string): Promise<VerifiedWalletRecord[]> {
  const rows = await read(db, userId, "select * from verified_wallets where user_id = $1 order by verified_at", [userId]);
  return rows.map((r) => toRecord(r));
}

export async function listWorkspaceWallets(db: Database, userId: string, workspaceId: string): Promise<WalletRecord[]> {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const { rows } = await tx.query<Row>(
      "select * from wallets where workspace_id = $1 order by (role = 'settlement') desc, created_at asc",
      [workspaceId]
    );
    return rows.map((r) => toRecord<WalletRecord>(r));
  });
}

function normalizeWalletAddress(network: NetworkId, rawAddress: string): string {
  const trimmed = rawAddress.trim();
  if (network.startsWith("hedera-")) {
    if (!isValidHederaAccountId(trimmed)) throw new StoreError("invalid", "Hedera accounts must match 0.0.x format.");
    return trimmed;
  }
  if (!isAddress(trimmed, { strict: false })) throw new StoreError("invalid", "Unichain wallet must be a valid 0x EVM address.");
  return trimmed.toLowerCase();
}

export async function addWorkspaceWallet(
  db: Database,
  userId: string,
  workspaceId: string,
  input: { network: NetworkId; address: string; role: WalletRecord["role"]; label?: string | null }
): Promise<WalletRecord> {
  if (!["settlement", "funding", "read_only"].includes(input.role)) {
    throw new StoreError("invalid", "Invalid wallet role.");
  }
  const address = normalizeWalletAddress(input.network, input.address);
  const label = input.label?.trim() ? input.label.trim().slice(0, 80) : null;

  return transaction(db, userId, async (tx) => {
    const ws = await requireRole(tx, userId, workspaceId, WRITERS);
    if (!networkMatchesEnvironment(input.network, ws.environment)) {
      throw new StoreError("invalid", `Network ${input.network} does not match workspace environment ${ws.environment}.`);
    }
    const isVerifiedAgentFundingWallet =
      ws.environment === "testnet" &&
      input.network === "hedera-testnet" &&
      input.role === "funding" &&
      agentSigner()?.accountId === address;

    const verified = isVerifiedAgentFundingWallet
      ? { verified_at: new Date().toISOString() }
      : input.network.startsWith("hedera-")
        ? (await tx.query<Row>(
            "select verified_at from verified_wallets where network = $1 and account_id = $2 and user_id = $3",
            [input.network, address, userId]
          )).rows[0]
        : undefined;

    if ((input.role === "settlement" || input.role === "funding") && !verified) {
      throw new StoreError("forbidden", "Verify wallet ownership before authorizing an active funding or settlement wallet.");
    }
    if (input.role === "settlement") {
      const wsRow = (await tx.query<Row>("select settlement_account_id, settlement_network from workspaces where id = $1", [workspaceId])).rows[0];
      if (wsRow.settlement_network !== input.network || (wsRow.settlement_account_id && wsRow.settlement_account_id !== address)) {
        throw new StoreError("conflict", "Settlement wallet must match the workspace settlement account and network.");
      }
    }

    const existing = (await tx.query<Row>(
      "select * from wallets where workspace_id = $1 and network = $2 and address = $3 for update",
      [workspaceId, input.network, address]
    )).rows[0];
    if (existing && !existing.disabled_at) {
      throw new StoreError("conflict", "This wallet is already associated with the workspace.");
    }

    const ownershipAt = verified?.verified_at ?? null;
    const { rows } = existing
      ? await tx.query<Row>(
          `update wallets set role = $2, label = $3, ownership_verified_at = coalesce($4, ownership_verified_at), disabled_at = null
           where id = $1 returning *`,
          [existing.id, input.role, label, ownershipAt]
        )
      : await tx.query<Row>(
          `insert into wallets (workspace_id, environment, network, address, role, label, ownership_verified_at)
           values ($1, $2, $3, $4, $5, $6, $7) returning *`,
          [workspaceId, ws.environment, input.network, address, input.role, label, ownershipAt]
        );

    await recordAgentEvent(tx, workspaceId, {
      stage: "verify",
      eventType: "wallet_associated",
      detail: { walletId: rows[0].id, network: input.network, address, role: input.role, verified: Boolean(ownershipAt) },
    });
    return toRecord<WalletRecord>(rows[0]);
  });
}

export async function updateWorkspaceWallet(
  db: Database,
  userId: string,
  workspaceId: string,
  walletId: string,
  patch: { role?: WalletRecord["role"]; label?: string | null; disabled?: boolean }
): Promise<WalletRecord> {
  const id = requireUuid(walletId, "wallet");
  if (patch.role !== undefined && !["settlement", "funding", "read_only"].includes(patch.role)) {
    throw new StoreError("invalid", "Invalid wallet role.");
  }

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const current = (await tx.query<Row>(
      "select * from wallets where workspace_id = $1 and id = $2 for update",
      [workspaceId, id]
    )).rows[0];
    if (!current) throw new StoreError("not_found", "Wallet not found in this workspace.");

    const nextRole = patch.role ?? (current.role as WalletRecord["role"]);
    let verifiedAt = current.ownership_verified_at as Date | string | null;
    if ((nextRole === "settlement" || nextRole === "funding") && !verifiedAt) {
      const verified = (current.network as string).startsWith("hedera-")
        ? (await tx.query<Row>(
            "select verified_at from verified_wallets where network = $1 and account_id = $2 and user_id = $3",
            [current.network, current.address, userId]
          )).rows[0]
        : undefined;
      if (!verified) {
        throw new StoreError("forbidden", "Verify wallet ownership before promoting to an authorized funding or settlement wallet.");
      }
      verifiedAt = verified.verified_at as Date | string;
    }

    if (patch.disabled === true) {
      if (current.role === "settlement" || nextRole === "settlement") {
        throw new StoreError("conflict", "Primary settlement wallet cannot be disabled.");
      }
      const held = (await tx.query<{ cnt: number }>(
        "select count(*)::int as cnt from capital_allocations where wallet_id = $1 and state in ('reserved', 'committed', 'in_flight')",
        [id]
      )).rows[0].cnt;
      if (held > 0) {
        throw new StoreError("conflict", "Cannot disable a wallet with active reserved, committed, or in-flight capital.");
      }
    }

    const nextLabel = patch.label !== undefined ? (patch.label?.trim() ? patch.label.trim().slice(0, 80) : null) : current.label;
    const nextDisabled = patch.disabled === undefined ? current.disabled_at : (patch.disabled ? new Date() : null);

    const { rows } = await tx.query<Row>(
      `update wallets set role = $2, label = $3, ownership_verified_at = $4, disabled_at = $5
       where id = $1 returning *`,
      [id, nextRole, nextLabel, verifiedAt, nextDisabled]
    );
    await recordAgentEvent(tx, workspaceId, {
      stage: "verify",
      eventType: patch.disabled ? "wallet_disabled" : "wallet_updated",
      detail: { walletId: id, role: nextRole, disabled: Boolean(nextDisabled) },
    });
    return toRecord<WalletRecord>(rows[0]);
  });
}

// Policies -----------------------------------------------------------------------------------------------------

const VALID_ALLOWED_NETWORKS = ["hedera", "unichain"] as const;
const VALID_ALLOWED_OPS = [
  "balance-read",
  "quote-discovery",
  "local-swap",
  "settlement-transfer",
  "cross-chain-transfer",
  "evidence-purchase",
  "audit-anchor",
] as const;

export function validatePolicyInput(p: FinancialPolicy) {
  if (!Number.isFinite(p.maxPerOperationUsdc) || p.maxPerOperationUsdc <= 0) {
    throw new StoreError("invalid", "Max spending per operation must be > 0 USDC.");
  }
  const perOpMicro = BigInt(usdc(p.maxPerOperationUsdc) ?? "0");
  if (perOpMicro <= BigInt(0)) {
    throw new StoreError("invalid", "Max spending per operation must be >= 0.000001 USDC.");
  }
  if (!Number.isFinite(p.maxDailySpendUsdc) || p.maxDailySpendUsdc < p.maxPerOperationUsdc) {
    throw new StoreError("invalid", "Max daily spending must be >= max per operation.");
  }
  const dailyMicro = BigInt(usdc(p.maxDailySpendUsdc) ?? "0");
  if (dailyMicro < perOpMicro) {
    throw new StoreError("invalid", "Max daily spending must be >= max per operation.");
  }
  if (p.maxCapitalExpenditureUsdc !== undefined) {
    if (!Number.isFinite(p.maxCapitalExpenditureUsdc) || p.maxCapitalExpenditureUsdc <= 0 || p.maxCapitalExpenditureUsdc > p.maxDailySpendUsdc) {
      throw new StoreError("invalid", "Max capital expenditure must be > 0 and <= max daily spend.");
    }
    const capExMicro = BigInt(usdc(p.maxCapitalExpenditureUsdc) ?? "0");
    if (capExMicro <= BigInt(0) || capExMicro > dailyMicro) {
      throw new StoreError("invalid", "Max capital expenditure must be > 0 and <= max daily spend.");
    }
  }
  if (p.maxExecutionCostUsdc !== undefined) {
    if (!Number.isFinite(p.maxExecutionCostUsdc) || p.maxExecutionCostUsdc <= 0 || p.maxExecutionCostUsdc > p.maxPerOperationUsdc) {
      throw new StoreError("invalid", "Max execution cost must be > 0 and <= max per operation.");
    }
    const execMicro = BigInt(usdc(p.maxExecutionCostUsdc) ?? "0");
    if (execMicro <= BigInt(0) || execMicro > perOpMicro) {
      throw new StoreError("invalid", "Max execution cost must be > 0 and <= max per operation.");
    }
  }
  if (!Number.isFinite(p.maxIntelligenceBudgetUsdc) || p.maxIntelligenceBudgetUsdc < 0) {
    throw new StoreError("invalid", "Max intelligence budget cannot be negative.");
  }
  usdc(p.maxIntelligenceBudgetUsdc);
  if (p.minTreasuryReserveUsdc !== undefined) {
    if (!Number.isFinite(p.minTreasuryReserveUsdc) || p.minTreasuryReserveUsdc < 0) {
      throw new StoreError("invalid", "Minimum treasury reserve cannot be negative.");
    }
    usdc(p.minTreasuryReserveUsdc);
  }
  if (p.maxSlippageBps !== undefined && (!Number.isInteger(p.maxSlippageBps) || p.maxSlippageBps < 0 || p.maxSlippageBps > 10000)) {
    throw new StoreError("invalid", "Max slippage bps must be an integer between 0 and 10000.");
  }
  if (!Array.isArray(p.allowedExecutionNetworks) || p.allowedExecutionNetworks.length === 0 || !p.allowedExecutionNetworks.every((n) => VALID_ALLOWED_NETWORKS.includes(n))) {
    throw new StoreError("invalid", "At least one valid execution network is required.");
  }
  if (!Array.isArray(p.allowedOperations) || p.allowedOperations.length === 0 || !p.allowedOperations.every((op) => VALID_ALLOWED_OPS.includes(op))) {
    throw new StoreError("invalid", "At least one valid allowed operation is required.");
  }
}

async function insertPolicy(tx: Tx, workspaceId: string, userId: string, p: FinancialPolicy, strict = true) {
  if (strict) validatePolicyInput(p);
  const permissions = {
    allowCrossChainFunding: Boolean(p.allowCrossChainFunding),
    allowMixedFunding: Boolean(p.allowMixedFunding && p.allowCrossChainFunding),
    allowUniswapSourcing: Boolean(p.allowUniswapSourcing && p.allowCrossChainFunding),
    allowX402Evidence: Boolean(p.allowX402Evidence && !p.paidEvidencePaused),
    // Automated/delegated execution stays disabled until execution endpoints are implemented in a later phase.
    delegatedExecutionRequested: false,
    executionPaused: Boolean(p.executionPaused),
    paidEvidencePaused: Boolean(p.paidEvidencePaused),
  };
  const { rows } = await tx.query<Row>(
    `insert into financial_policies (workspace_id, version, max_per_operation_usdc, max_daily_spend_usdc,
       max_capital_expenditure_usdc, max_execution_cost_usdc, max_intelligence_budget_usdc, min_treasury_reserve_usdc,
       max_slippage_bps, require_human_approval, allowed_networks, allowed_operations, permissions, bound_account_id, created_by)
     select $1, coalesce(max(version), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
     from financial_policies where workspace_id = $1 returning *`,
    [workspaceId, usdc(p.maxPerOperationUsdc), usdc(p.maxDailySpendUsdc), usdc(p.maxCapitalExpenditureUsdc),
      usdc(p.maxExecutionCostUsdc), usdc(p.maxIntelligenceBudgetUsdc, !strict), usdc(p.minTreasuryReserveUsdc, !strict), p.maxSlippageBps ?? null,
      p.requireHumanApproval, p.allowedExecutionNetworks, p.allowedOperations, JSON.stringify(permissions), p.boundAccountId, userId]
  );
  return toRecord<FinancialPolicyRecord>(rows[0]);
}

/** Policies are never edited: each change is a new version. Concurrent writers get a conflict, not an overwrite. */
export function createPolicyVersion(
  db: Database,
  userId: string,
  workspaceId: string,
  policy: FinancialPolicy,
  options?: { recordEvent?: boolean; validate?: boolean }
) {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, APPROVERS);
    const created = await insertPolicy(tx, workspaceId, userId, policy, Boolean(options?.validate));
    if (options?.recordEvent) {
      await recordAgentEvent(tx, workspaceId, {
        stage: "verify",
        eventType: "policy_version_created",
        detail: {
          version: created.version,
          maxPerOperationUsdc: created.maxPerOperationUsdc,
          maxDailySpendUsdc: created.maxDailySpendUsdc,
          requireHumanApproval: created.requireHumanApproval,
          executionPaused: Boolean(created.permissions.executionPaused),
        },
      });
    }
    return created;
  });
}

export async function listPolicyVersions(db: Database, userId: string, workspaceId: string): Promise<FinancialPolicyRecord[]> {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const { rows } = await tx.query<Row>(
      "select * from financial_policies where workspace_id = $1 order by version desc",
      [workspaceId]
    );
    return rows.map((r) => toRecord<FinancialPolicyRecord>(r));
  });
}

// Obligations --------------------------------------------------------------------------------------------------

export interface ObligationInput {
  name: string;
  asset: SettlementAsset;
  amount: BaseUnits;
  destinationAccountId: string;
  deadline: string;
  objectiveId?: string | null;
  priority?: number;
}

export async function listObligations(
  db: Database,
  userId: string,
  workspaceId: string,
  opts?: { status?: "active" | "settled" | "cancelled" | "all"; limit?: number; offset?: number }
): Promise<ObligationRecord[]> {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const status = opts?.status && opts.status !== "all" ? opts.status : null;
    const { rows } = await tx.query<Row>(
      `select * from obligations where workspace_id = $1 and ($2::text is null or status = $2)
       order by deadline asc, created_at desc limit $3 offset $4`,
      [workspaceId, status, opts?.limit ?? 100, opts?.offset ?? 0]
    );
    return rows.map((r) => toRecord<ObligationRecord>(r));
  });
}

export async function createObligation(db: Database, userId: string, workspaceId: string, input: ObligationInput): Promise<ObligationRecord> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 160) throw new StoreError("invalid", "Obligation name must be 2 to 160 characters.");
  if (BigInt(units(input.amount)) <= BigInt(0)) throw new StoreError("invalid", "Obligation amount must be > 0.");
  if (!isValidHederaAccountId(input.destinationAccountId.trim())) throw new StoreError("invalid", "Destination Hedera account ID must match 0.0.x.");
  if (!(Date.parse(input.deadline) > Date.now())) throw new StoreError("invalid", "Obligation deadline must be in the future.");
  const linkedObjId = input.objectiveId ? requireUuid(input.objectiveId, "objective") : null;
  const rawPriority = input.priority ?? 50;
  if (!Number.isInteger(rawPriority) || rawPriority < 1 || rawPriority > 100) {
    throw new StoreError("invalid", "Obligation priority must be an integer between 1 and 100.");
  }

  return transaction(db, userId, async (tx) => {
    const ws = await requireRole(tx, userId, workspaceId, WRITERS);
    const aid = assetId(ws.settlement_network, input.asset);
    if (linkedObjId) {
      const obj = await tx.query("select 1 from objectives where workspace_id = $1 and id = $2", [workspaceId, linkedObjId]);
      if (!obj.rows[0]) throw new StoreError("invalid", "Linked objective does not belong to this workspace.");
    }
    const { rows } = await tx.query<Row>(
      `insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, objective_id, priority)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
      [workspaceId, ws.settlement_network, name, aid, units(input.amount), input.destinationAccountId.trim(), input.deadline, linkedObjId, rawPriority]
    );
    await recordAgentEvent(tx, workspaceId, {
      objectiveId: linkedObjId,
      stage: "anticipate",
      eventType: "obligation_created",
      detail: { obligationId: rows[0].id, name, assetId: aid, amount: units(input.amount), priority: rawPriority },
    });
    return toRecord<ObligationRecord>(rows[0]);
  });
}

export async function updateObligation(
  db: Database,
  userId: string,
  workspaceId: string,
  obligationId: string,
  patch: Partial<ObligationInput> & { status?: "active" | "settled" | "cancelled" }
): Promise<ObligationRecord> {
  const id = requireUuid(obligationId, "obligation");
  if (patch.status === "settled") {
    throw new StoreError("conflict", "Obligations can only be marked settled after verified execution transaction evidence.");
  }

  return transaction(db, userId, async (tx) => {
    const ws = await requireRole(tx, userId, workspaceId, WRITERS);
    const current = (await tx.query<Row>(
      "select * from obligations where workspace_id = $1 and id = $2 for update",
      [workspaceId, id]
    )).rows[0];
    if (!current) throw new StoreError("not_found", "Obligation not found in this workspace.");
    if (current.status !== "active") throw new StoreError("conflict", "Only active obligations can be modified or cancelled.");

    const nextStatus = patch.status === "cancelled" ? "cancelled" : "active";
    const nextName = patch.name !== undefined ? patch.name.trim() : (current.name as string);
    if (nextName.length < 2 || nextName.length > 160) throw new StoreError("invalid", "Obligation name must be 2 to 160 characters.");
    const nextAmount = patch.amount !== undefined ? units(patch.amount) : (current.amount as string);
    if (BigInt(nextAmount) <= BigInt(0)) throw new StoreError("invalid", "Obligation amount must be > 0.");
    const nextDest = patch.destinationAccountId !== undefined ? patch.destinationAccountId.trim() : (current.destination_account_id as string);
    if (!isValidHederaAccountId(nextDest)) throw new StoreError("invalid", "Destination Hedera account ID must match 0.0.x.");
    const nextAssetId = patch.asset !== undefined ? assetId(ws.settlement_network, patch.asset) : (current.asset_id as string);
    const nextDeadline = patch.deadline !== undefined ? patch.deadline : (current.deadline as Date).toISOString();
    if (nextStatus === "active" && !(Date.parse(nextDeadline) > Date.now())) {
      throw new StoreError("invalid", "Obligation deadline must be in the future.");
    }
    const nextObjId = patch.objectiveId !== undefined ? (patch.objectiveId ? requireUuid(patch.objectiveId, "objective") : null) : (current.objective_id as string | null);
    if (nextObjId) {
      const obj = await tx.query("select 1 from objectives where workspace_id = $1 and id = $2", [workspaceId, nextObjId]);
      if (!obj.rows[0]) throw new StoreError("invalid", "Linked objective does not belong to this workspace.");
    }
    const nextPriority = patch.priority !== undefined ? patch.priority : Number(current.priority ?? 50);
    if (!Number.isInteger(nextPriority) || nextPriority < 1 || nextPriority > 100) {
      throw new StoreError("invalid", "Obligation priority must be an integer between 1 and 100.");
    }

    const { rows } = await tx.query<Row>(
      `update obligations set name = $2, asset_id = $3, amount = $4, destination_account_id = $5,
         deadline = $6, status = $7, objective_id = $8, priority = $9, updated_at = now()
       where id = $1 returning *`,
      [id, nextName, nextAssetId, nextAmount, nextDest, nextDeadline, nextStatus, nextObjId, nextPriority]
    );
    await recordAgentEvent(tx, workspaceId, {
      objectiveId: nextObjId,
      stage: "anticipate",
      eventType: nextStatus === "cancelled" ? "obligation_cancelled" : "obligation_updated",
      detail: { obligationId: id, status: nextStatus, amount: nextAmount, priority: nextPriority },
    });
    return toRecord<ObligationRecord>(rows[0]);
  });
}

// Objectives ---------------------------------------------------------------------------------------------------

export interface ObjectiveInput {
  name: string;
  description?: string;
  destinationAccountId: string;
  asset: SettlementAsset;
  targetAmount: BaseUnits;
  amountInterpretation?: "target_total_balance" | "additional_amount";
  associatedObligationIds?: string[];
  deadlinePreset?: string;
  deadline: string;
  constraints: ObjectiveConstraints;
  status?: "draft" | "created";
}

async function validateObjectiveAgainstPolicy(
  tx: Tx,
  workspaceId: string,
  o: ObjectiveInput,
  status: ObjectiveStatus
) {
  if (!o.constraints || typeof o.constraints !== "object") {
    throw new StoreError("invalid", "Objective constraints are required.");
  }
  if (o.name.trim().length < 2 || o.name.trim().length > 160) {
    throw new StoreError("invalid", "Objective name must be 2 to 160 characters.");
  }
  if (!isValidHederaAccountId(o.destinationAccountId.trim())) {
    throw new StoreError("invalid", "Destination Hedera account ID must match 0.0.x.");
  }
  if (BigInt(units(o.targetAmount)) <= BigInt(0)) {
    throw new StoreError("invalid", "Target settlement amount must be > 0.");
  }
  if (Number.isNaN(Date.parse(o.deadline)) || (status !== "draft" && !(Date.parse(o.deadline) > Date.now()))) {
    throw new StoreError("invalid", "Deadline must be in the future.");
  }

  const { rows: policyRows } = await tx.query<Row>(
    "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
    [workspaceId]
  );
  const p = policyRows[0];
  if (!p) throw new StoreError("invalid", "Workspace financial policy missing.");
  const perms = (p.permissions as Row | undefined) ?? {};

  const execLimit = BigInt((p.max_execution_cost_usdc as string | null) ?? (p.max_per_operation_usdc as string));
  const perOpLimit = BigInt(p.max_per_operation_usdc as string);
  const capExLimit = BigInt((p.max_capital_expenditure_usdc as string | null) ?? (p.max_daily_spend_usdc as string));
  const dailyLimit = BigInt(p.max_daily_spend_usdc as string);
  const intelLimit = BigInt(p.max_intelligence_budget_usdc as string);
  const reserveFloor = BigInt((p.min_treasury_reserve_usdc as string | null) ?? "0");
  const slippageLimit = (p.max_slippage_bps as number | null) ?? 1000;

  const execMicro = BigInt(usdc(o.constraints.maxExecutionCostUsdc) ?? "0");
  const intelMicro = BigInt(usdc(o.constraints.maxIntelligenceBudgetUsdc) ?? "0");
  const capExMicro = BigInt(usdc(o.constraints.maxCapitalExpenditureUsdc) ?? "0");
  const reserveMicro = BigInt(usdc(o.constraints.minTreasuryReserveUsdc) ?? "0");

  if (execMicro <= BigInt(0) || execMicro > execLimit || execMicro > perOpLimit) {
    throw new StoreError("invalid", "Max execution cost exceeds workspace financial policy.");
  }
  if (intelMicro > intelLimit) {
    throw new StoreError("invalid", "Intelligence budget exceeds workspace policy limit.");
  }
  if (capExMicro <= BigInt(0) || capExMicro > capExLimit || capExMicro > dailyLimit) {
    throw new StoreError("invalid", "Max capital expenditure exceeds workspace policy limit.");
  }
  if (reserveMicro < reserveFloor) {
    throw new StoreError("invalid", "Minimum treasury reserve is below workspace policy floor.");
  }
  if (!Number.isInteger(o.constraints.maxSlippageBps) || o.constraints.maxSlippageBps < 0 || o.constraints.maxSlippageBps > slippageLimit) {
    throw new StoreError("invalid", "Max slippage exceeds workspace policy limit.");
  }
  if (!perms.allowCrossChainFunding && (o.constraints.allowCrossChainFunding || o.constraints.allowedFundingNetworks?.includes("unichain") || o.constraints.allowedFundingSources?.includes("unichain") || o.constraints.allowedFundingSources?.includes("mixed"))) {
    throw new StoreError("invalid", "Cross-chain funding is disallowed by workspace policy.");
  }
  if (p.require_human_approval && !o.constraints.requireHumanApproval) {
    throw new StoreError("invalid", "Human approval cannot be disabled when required by workspace policy.");
  }
  if (status !== "draft" && perms.executionPaused) {
    throw new StoreError("conflict", "Active objective submission is paused by workspace emergency controls.");
  }

  if (o.associatedObligationIds?.length) {
    const cleanIds = o.associatedObligationIds.map((id) => requireUuid(id, "obligation"));
    const found = await tx.query<{ cnt: number }>(
      "select count(*)::int as cnt from obligations where workspace_id = $1 and id = any($2::uuid[])",
      [workspaceId, cleanIds]
    );
    if (found.rows[0].cnt !== new Set(cleanIds).size) {
      throw new StoreError("invalid", "Associated obligations must belong to this workspace.");
    }
  }
  return toRecord<FinancialPolicyRecord>(p);
}

async function insertObjective(
  tx: Tx,
  workspaceId: string,
  network: NetworkId,
  o: ObjectiveInput,
  status: ObjectiveStatus,
  importRef: string | null,
  policyMeta?: { policyId: string; policyVersion: number }
) {
  const { maxExecutionCostUsdc, maxIntelligenceBudgetUsdc, maxCapitalExpenditureUsdc, minTreasuryReserveUsdc, maxSlippageBps, ...rest } = o.constraints;
  const enriched = {
    ...rest,
    amountInterpretation: o.amountInterpretation ?? "target_total_balance",
    associatedObligationIds: o.associatedObligationIds ?? [],
    ...(o.deadlinePreset ? { deadlinePreset: o.deadlinePreset } : {}),
    ...(policyMeta ? { policyId: policyMeta.policyId, policyVersion: policyMeta.policyVersion } : {}),
  };
  const { rows } = await tx.query<Row>(
    `insert into objectives (workspace_id, network, name, description, destination_account_id, asset_id, target_amount, deadline,
       max_execution_cost_usdc, max_intelligence_budget_usdc, max_capital_expenditure_usdc, min_treasury_reserve_usdc,
       max_slippage_bps, constraints, status, import_ref)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ${importRef ? "on conflict do nothing" : ""} returning *`,
    [workspaceId, network, o.name.trim(), o.description ?? "", o.destinationAccountId.trim(), assetId(network, o.asset), units(o.targetAmount),
      o.deadline, usdc(maxExecutionCostUsdc), usdc(maxIntelligenceBudgetUsdc), usdc(maxCapitalExpenditureUsdc),
      usdc(minTreasuryReserveUsdc), maxSlippageBps, JSON.stringify(enriched), status, importRef]
  );
  return rows[0];
}

/** Duplicate live objectives (same name, asset, amount and deadline minute) are rejected by the database. */
export function createObjective(
  db: Database,
  userId: string,
  workspaceId: string,
  input: ObjectiveInput,
  options?: { recordAudit?: boolean; prompt?: string }
): Promise<ObjectiveRecord> {
  const extracted = options?.prompt ? extractObjectiveFromPrompt(options.prompt) : null;
  const resolvedInput: ObjectiveInput = extracted
    ? {
        ...input,
        name: input.name?.trim() ? input.name : (extracted.name ?? ""),
        description: input.description?.trim() ? input.description : options?.prompt?.trim(),
        asset: input.asset ?? extracted.asset ?? "USDC",
        deadlinePreset: input.deadlinePreset ?? extracted.deadlinePreset,
      }
    : input;

  const targetStatus = resolvedInput.status ?? "created";
  return transaction(db, userId, async (tx) => {
    const ws = await requireRole(tx, userId, workspaceId, WRITERS);
    const policy = await validateObjectiveAgainstPolicy(tx, workspaceId, resolvedInput, targetStatus);
    const row = await insertObjective(tx, workspaceId, ws.settlement_network, resolvedInput, targetStatus, null, {
      policyId: policy.id,
      policyVersion: policy.version,
    });
    const record = toRecord<ObjectiveRecord>(row);
    if (options?.recordAudit) {
      await recordAgentEvent(tx, workspaceId, {
        objectiveId: record.id,
        stage: "anticipate",
        eventType: targetStatus === "draft" ? "objective_draft_saved" : "objective_created",
        entityType: "objective",
        entityId: record.id,
        detail: {
          name: record.name,
          assetId: record.assetId,
          targetAmount: record.targetAmount,
          policyVersion: policy.version,
          amountInterpretation: resolvedInput.amountInterpretation ?? "target_total_balance",
        },
      });
      await appendAuditInTx(tx, workspaceId, {
        recordType: "objective_definition",
        objectiveId: record.id,
        payload: {
          objectiveId: record.id,
          name: record.name,
          assetId: record.assetId,
          targetAmount: record.targetAmount,
          deadline: record.deadline,
          policyVersion: policy.version,
          status: record.status,
        },
      });
    }
    return record;
  });
}

export async function listObjectives(
  db: Database,
  userId: string,
  workspaceId: string,
  opts?: { status?: string; limit?: number; offset?: number }
): Promise<ObjectiveRecord[]> {
  const statusFilter = opts?.status && opts.status !== "all" ? opts.status : null;
  const rows = await read(
    db,
    userId,
    `select o.* from objectives o join workspace_members m on m.workspace_id = o.workspace_id and m.user_id = $2
     where o.workspace_id = $1 and ($3::text is null or o.status = $3) order by o.deadline limit $4 offset $5`,
    [workspaceId, userId, statusFilter, opts?.limit ?? 100, opts?.offset ?? 0]
  );
  return rows.map((r) => toRecord(r));
}

export async function getObjective(db: Database, userId: string, workspaceId: string, objectiveId: string): Promise<ObjectiveRecord> {
  const id = requireUuid(objectiveId, "objective");
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const { rows } = await tx.query<Row>("select * from objectives where workspace_id = $1 and id = $2", [workspaceId, id]);
    if (!rows[0]) throw new StoreError("not_found", "Objective not found in this workspace.");
    return toRecord<ObjectiveRecord>(rows[0]);
  });
}

export function updateObjective(
  db: Database,
  userId: string,
  workspaceId: string,
  objectiveId: string,
  patch: Omit<Partial<ObjectiveInput>, "status"> & { status?: ObjectiveStatus },
  options?: { recordAudit?: boolean }
): Promise<ObjectiveRecord> {
  const id = requireUuid(objectiveId, "objective");
  return transaction(db, userId, async (tx) => {
    const ws = await requireRole(tx, userId, workspaceId, WRITERS);
    const current = (await tx.query<Row>(
      "select * from objectives where workspace_id = $1 and id = $2 for update",
      [workspaceId, id]
    )).rows[0];
    if (!current) throw new StoreError("not_found", "Objective not found in this workspace.");

    const currStatus = current.status as ObjectiveStatus;
    const blockingPlan = (
      await tx.query<{ id: string; status: string }>(
        `select ep.id, ep.status
         from execution_plans ep
         where ep.workspace_id = $1
           and ep.objective_id = $2
           and (
             ep.status in ('executing', 'recovering', 'paused')
             or exists (
               select 1 from execution_plan_operations op
               where op.workspace_id = $1
                 and op.plan_id = ep.id
                 and (
                   op.submission_count > 0
                   or op.status in ('submitting', 'submitted', 'confirming', 'confirmed', 'reconciliation_required', 'failed')
                 )
             )
           )
         limit 1
         for update of ep`,
        [workspaceId, id]
      )
    ).rows[0];
    if (blockingPlan) {
      throw new StoreError(
        "conflict",
        `Cannot update objective while execution plan ${blockingPlan.id} is in status '${blockingPlan.status}' or has submitted operations.`
      );
    }

    const hasTermEdits =
      patch.name !== undefined ||
      patch.description !== undefined ||
      patch.destinationAccountId !== undefined ||
      patch.asset !== undefined ||
      patch.targetAmount !== undefined ||
      patch.deadline !== undefined ||
      patch.constraints !== undefined ||
      patch.amountInterpretation !== undefined ||
      patch.associatedObligationIds !== undefined;

    const currConstraints = (current.constraints as Record<string, unknown>) ?? {};
    const currAsset: SettlementAsset = current.asset_id === "HBAR" ? "HBAR" : "USDC";
    const currentDeadlineIso =
      current.deadline instanceof Date ? current.deadline.toISOString() : String(current.deadline);
    const mergedInput: ObjectiveInput = {
      name: patch.name ?? (current.name as string),
      description: patch.description ?? (current.description as string),
      destinationAccountId: patch.destinationAccountId ?? (current.destination_account_id as string),
      asset: patch.asset ?? currAsset,
      targetAmount: patch.targetAmount ?? (current.target_amount as string),
      amountInterpretation: patch.amountInterpretation ?? ((currConstraints.amountInterpretation as "target_total_balance" | "additional_amount") ?? "target_total_balance"),
      associatedObligationIds: patch.associatedObligationIds ?? ((currConstraints.associatedObligationIds as string[]) ?? []),
      deadline: patch.deadline ?? currentDeadlineIso,
      constraints: patch.constraints ?? {
        maxExecutionCostUsdc: Number(current.max_execution_cost_usdc) / 1e6,
        maxIntelligenceBudgetUsdc: Number(current.max_intelligence_budget_usdc) / 1e6,
        maxCapitalExpenditureUsdc: Number(current.max_capital_expenditure_usdc) / 1e6,
        minTreasuryReserveUsdc: Number(current.min_treasury_reserve_usdc) / 1e6,
        maxSlippageBps: current.max_slippage_bps as number,
        allowCrossChainFunding: Boolean(currConstraints.allowCrossChainFunding),
        requireHumanApproval: Boolean(currConstraints.requireHumanApproval ?? true),
        allowedFundingSources: (currConstraints.allowedFundingSources as ObjectiveConstraints["allowedFundingSources"]) ?? ["hedera_local"],
        allowedFundingNetworks: (currConstraints.allowedFundingNetworks as ObjectiveConstraints["allowedFundingNetworks"]) ?? ["hedera"],
        allowedFundingAssets: (currConstraints.allowedFundingAssets as ObjectiveConstraints["allowedFundingAssets"]) ?? ["USDC"],
        executionRestrictions: String(currConstraints.executionRestrictions ?? ""),
      },
    };

    if (!hasTermEdits && patch.status && patch.status !== currStatus) {
      const allowedFrom = (Object.keys(OBJECTIVE_FLOW) as ObjectiveStatus[]).filter((s) => OBJECTIVE_FLOW[s].includes(patch.status!));
      if (!allowedFrom.includes(currStatus)) {
        throw new StoreError("conflict", `Objective cannot move to ${patch.status} from ${currStatus}.`);
      }
      let nextConstraintsJson: string | null = null;
      if (currStatus === "draft" && patch.status === "created") {
        const policy = await validateObjectiveAgainstPolicy(tx, workspaceId, mergedInput, "created");
        nextConstraintsJson = JSON.stringify({
          ...currConstraints,
          policyId: policy.id,
          policyVersion: policy.version,
        });
      }
      const { rows } = await tx.query<Row>(
        `update objectives
         set status = $3,
             constraints = coalesce($5::jsonb, constraints),
             updated_at = now()
         where workspace_id = $1 and id = $2 and status = any($4)
         returning *`,
        [workspaceId, id, patch.status, allowedFrom, nextConstraintsJson]
      );
      if (!rows[0]) throw new StoreError("conflict", `Objective cannot move to ${patch.status} from ${currStatus}.`);
      const updated = toRecord<ObjectiveRecord>(rows[0]);
      if (options?.recordAudit) {
        await recordAgentEvent(tx, workspaceId, {
          objectiveId: id,
          stage: "anticipate",
          eventType: `objective_${patch.status}`,
          entityType: "objective",
          entityId: id,
          detail: { previousStatus: currStatus, nextStatus: patch.status },
        });
      }
      return updated;
    }

    if (["executing", "recovering", "completed", "failed", "cancelled"].includes(currStatus)) {
      throw new StoreError("conflict", `Cannot modify objective terms when status is ${currStatus}.`);
    }

    const nextStatus: ObjectiveStatus =
      currStatus === "draft" ? (patch.status === "created" ? "created" : "draft") : "created";
    const policy = await validateObjectiveAgainstPolicy(tx, workspaceId, mergedInput, nextStatus);

    // Modifying terms invalidates prior authorizations & verified strategies so stale approvals cannot execute.
    await tx.query(
      "update authorizations set revoked_at = now() where workspace_id = $1 and objective_id = $2 and revoked_at is null",
      [workspaceId, id]
    );
    await tx.query(
      "update strategies set verification = 'failed', verified_at = null where workspace_id = $1 and objective_id = $2 and verification = 'passed'",
      [workspaceId, id]
    );

    const { maxExecutionCostUsdc, maxIntelligenceBudgetUsdc, maxCapitalExpenditureUsdc, minTreasuryReserveUsdc, maxSlippageBps, ...rest } = mergedInput.constraints;
    const enriched = {
      ...rest,
      amountInterpretation: mergedInput.amountInterpretation,
      associatedObligationIds: mergedInput.associatedObligationIds,
      policyId: policy.id,
      policyVersion: policy.version,
    };

    const { rows } = await tx.query<Row>(
      `update objectives set name = $2, description = $3, destination_account_id = $4, asset_id = $5, target_amount = $6,
         deadline = $7, max_execution_cost_usdc = $8, max_intelligence_budget_usdc = $9, max_capital_expenditure_usdc = $10,
         min_treasury_reserve_usdc = $11, max_slippage_bps = $12, constraints = $13, status = $14, updated_at = now()
       where id = $1 returning *`,
      [id, mergedInput.name.trim(), mergedInput.description ?? "", mergedInput.destinationAccountId.trim(),
        assetId(ws.settlement_network, mergedInput.asset), units(mergedInput.targetAmount), mergedInput.deadline,
        usdc(maxExecutionCostUsdc), usdc(maxIntelligenceBudgetUsdc), usdc(maxCapitalExpenditureUsdc),
        usdc(minTreasuryReserveUsdc), maxSlippageBps, JSON.stringify(enriched), nextStatus]
    );
    const updated = toRecord<ObjectiveRecord>(rows[0]);
    if (options?.recordAudit) {
      await recordAgentEvent(tx, workspaceId, {
        objectiveId: id,
        stage: "anticipate",
        eventType: "objective_updated",
        entityType: "objective",
        entityId: id,
        detail: { previousStatus: currStatus, nextStatus, invalidatedStrategiesAndApprovals: currStatus !== "draft" && currStatus !== "created", policyVersion: policy.version },
      });
      await appendAuditInTx(tx, workspaceId, {
        recordType: "objective_definition",
        objectiveId: id,
        payload: { objectiveId: id, name: updated.name, targetAmount: updated.targetAmount, deadline: updated.deadline, status: updated.status, policyVersion: policy.version },
      });
    }
    return updated;
  });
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
    return reserveInTx(tx, workspaceId, r);
  });
}

/** Same reservation inside a caller's transaction (the wallet row lock still serializes concurrent spenders). */
export async function reserveInTx(tx: Tx, workspaceId: string, r: ReservationInput) {
    const wallet = await tx.query("select 1 from wallets where workspace_id = $1 and id = $2 and disabled_at is null and role in ('settlement', 'funding') for update", [workspaceId, r.walletId]);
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
    return appendAuditInTx(tx, workspaceId, input);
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
  if (typeof w.policy !== "object" || !w.policy) return Promise.reject(new StoreError("invalid", "A financial policy is required."));
  try {
    validatePolicyInput(w.policy);
  } catch (err) {
    return Promise.reject(err);
  }
  const mine = <T extends { workspaceId: string; mode: string; environment: string }>(items: T[] = []) =>
    items.filter((i) => i.workspaceId === w.id && i.mode === "wallet" && i.environment === w.environment);

  return transaction(db, userId, async (tx) => {
    // Only the verified owner of the settlement account can bring it into a genuine workspace.
    const verified = (await tx.query<Row>("select verified_at from verified_wallets where network = $1 and account_id = $2",
      [settlementNetwork(w.environment).id, w.settlementAccountId])).rows[0];
    if (!verified) throw new StoreError("forbidden", "Verify wallet ownership before importing this workspace.");
    const ws = (await insertWorkspace(tx, userId, { name: w.name, environment: w.environment, settlementAccountId: w.settlementAccountId,
      settlementAsset: w.defaultSettlementAsset, displayCurrency: w.displayCurrency, policy: w.policy }, w.id)) ??
      (await tx.query<Row>("select * from workspaces where owner_id = $1 and import_ref = $2", [userId, w.id])).rows[0];
    const workspaceId = ws.id as string;
    const network = ws.settlement_network as NetworkId;
    await tx.query(
      `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
       values ($1, $2, $3, $4, 'settlement', $5) on conflict do nothing`,
      [workspaceId, ws.environment, network, ws.settlement_account_id, verified.verified_at]
    );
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
      await attempt(async () => {
        const targetStatus = IMPORTABLE_STATUS.includes(o.status) ? o.status : "created";
        const objInput: ObjectiveInput = {
          name: o.name,
          description: o.description,
          destinationAccountId: o.settlementAccountId,
          asset: o.asset,
          targetAmount: o.targetAmountBaseUnits,
          deadline: o.deadlineIso,
          constraints: o.constraints,
        };
        const policy =
          targetStatus !== "draft"
            ? await validateObjectiveAgainstPolicy(tx, workspaceId, objInput, targetStatus)
            : undefined;
        return insertObjective(
          tx,
          workspaceId,
          network,
          objInput,
          targetStatus,
          o.id,
          policy ? { policyId: policy.id, policyVersion: policy.version } : undefined
        );
      });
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
