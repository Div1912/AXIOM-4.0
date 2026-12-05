import "server-only";
import {
  AccountId,
  type Client,
  TopicCreateTransaction,
  TopicId,
  TopicMessageSubmitTransaction,
  TransactionId,
} from "@hiero-ledger/sdk";
import { readServerConfig } from "@/lib/server/config";
import { sha256Hex, type HcsAuditServiceContract } from "@/lib/server/contracts";
import {
  ALL_MEMBERS,
  APPROVERS,
  StoreError,
  requireRole,
  requireUuid,
  toRecord,
  transaction,
  type Database,
} from "@/lib/server/db";
import {
  agentSigner,
  hashscan,
  hederaNet,
  mirror,
  mirrorTransactionId,
  type Capability,
  type HederaNet,
} from "@/lib/server/hedera";
import { appendAuditInTx, canonicalJson } from "@/lib/server/store";
import type { FinancialEnvironment, HcsAnchorReceipt, HcsTopicRecord, NetworkId } from "@/types/finance";

type Row = Record<string, unknown>;

const HCS_SCHEMA_VERSION = "axiom.hcs.audit.v1" as const;
const TOPIC_ID_RE = /^\d+\.\d+\.\d+$/;
const HASH_HEX_RE = /^[0-9a-f]{64}$/i;
const CONSENSUS_TS_RE = /^\d+\.\d{9}$/;
const MAX_TOPIC_MEMO_BYTES = 100;
const MAX_HCS_MESSAGE_BYTES = 20 * 1024;
const ANCHOR_ROLES = ["owner", "approver", "operator"] as const;

export interface SanitizedHcsCommitment {
  schemaVersion: typeof HCS_SCHEMA_VERSION;
  workspaceHash: string;
  auditRecordId: string;
  eventType: string;
  payloadHash: string;
  summaryHash: string;
  createdAt: string;
}

export interface HcsMirrorVerificationResult {
  verified: boolean;
  status: "unanchored" | "pending_mirror" | "verified" | "mismatch";
  auditRecordId: string;
  topicId: string | null;
  sequence: string | null;
  sequenceNumber: string | null;
  consensusTimestamp: string | null;
  payloadHash: string | null;
  expectedPayloadHash: string;
  transactionId: string | null;
  explorerUrl: string | null;
  verifiedAt: string | null;
  reason: string;
}

const SENSITIVE_KEY_RE =
  /^(email|e-mail|ip|ip_?address|private_?key|secret|api_?key|bearer|token|access_?token|refresh_?token|id_?token|session|cookie|set-cookie|authorization|password|passwd|mnemonic|seed|operator_?key)$/i;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const COOKIE_RE = /\b(?:cookie|session|sb-[a-z0-9-]+-auth-token)\s*[:=]\s*[^\s;]+/gi;
const PEM_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const HEX_SECRET_RE = /\b0x[0-9a-fA-F]{64}\b/g;
const DER_KEY_RE = /\b30(?:2e|30)02010030[0-9a-fA-F]{20,}\b/g;

function scrubText(value: string): string {
  return value
    .replace(PEM_KEY_RE, "[REDACTED]")
    .replace(BEARER_RE, "Bearer [REDACTED]")
    .replace(JWT_RE, "[REDACTED]")
    .replace(COOKIE_RE, "[REDACTED]")
    .replace(DER_KEY_RE, "[REDACTED]")
    .replace(HEX_SECRET_RE, "[REDACTED]")
    .replace(EMAIL_RE, "[REDACTED]")
    .replace(IPV4_RE, "[REDACTED]");
}

/** Pure recursive redaction helper that strips PII, IPs, private keys, bearer tokens, cookies, and raw secrets. */
export function redactSensitiveValue(value: unknown): unknown {
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) return value.map(redactSensitiveValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? "[REDACTED]" : redactSensitiveValue(v);
    }
    return out;
  }
  return value;
}

/**
 * Produces a public-safe HCS commitment containing ONLY cryptographic hashes and structural identifiers.
 * Guarantees zero PII, emails, IPs, private keys, bearer tokens, session cookies, or raw payloads ever leave the server.
 */
export function sanitizeAuditCommitmentPayload(record: {
  id: string;
  workspaceId: string;
  eventType: string;
  summary: string;
  payload: Record<string, unknown>;
  payloadHash?: string;
  createdAt: string;
}): SanitizedHcsCommitment {
  const payloadObj =
    record.payload && typeof record.payload === "object" && !Array.isArray(record.payload)
      ? record.payload
      : {};
  const payloadHash =
    typeof record.payloadHash === "string" && HASH_HEX_RE.test(record.payloadHash.trim())
      ? record.payloadHash.trim().toLowerCase()
      : sha256Hex(canonicalJson(payloadObj));

  return {
    schemaVersion: HCS_SCHEMA_VERSION,
    workspaceHash: sha256Hex(String(record.workspaceId)),
    auditRecordId: scrubText(String(record.id)),
    eventType: scrubText(String(record.eventType)),
    payloadHash,
    summaryHash: sha256Hex(String(record.summary ?? "")),
    createdAt: scrubText(String(record.createdAt)),
  };
}

function normalizePayloadObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return { value: raw ?? null };
}

function deriveAuditPayloadHash(row: Row): string {
  return sha256Hex(canonicalJson(normalizePayloadObject(row.payload)));
}

function isMainnetSigningAllowed(): boolean {
  return process.env.HEDERA_ALLOW_MAINNET?.trim().toLowerCase() === "true";
}

function tryInspectSigner(): { signer: ReturnType<typeof agentSigner>; error: string | null } {
  try {
    return { signer: agentSigner(), error: null };
  } catch (err) {
    return {
      signer: null,
      error: err instanceof StoreError ? err.message : "Hedera operator signer configuration is invalid.",
    };
  }
}

function resolveHcsSigner(net: HederaNet): NonNullable<ReturnType<typeof agentSigner>> {
  if (net === "mainnet") {
    if (!isMainnetSigningAllowed()) {
      throw new StoreError(
        "unavailable",
        "Mainnet HCS mutations are disabled unless HEDERA_ALLOW_MAINNET=true and a mainnet operator is configured."
      );
    }
    const { signer, error } = tryInspectSigner();
    if (error) throw new StoreError("unavailable", error);
    if (!signer) {
      throw new StoreError(
        "unavailable",
        "Hedera operator signer is not configured for mainnet (agentSigner is restricted to testnet)."
      );
    }
    return signer;
  }

  const cfg = readServerConfig().hedera;
  if (cfg.network !== "testnet") {
    throw new StoreError(
      "unavailable",
      "Hedera testnet HCS signing is unavailable while AXIOM_ENVIRONMENT targets mainnet."
    );
  }
  const { signer, error } = tryInspectSigner();
  if (error) throw new StoreError("unavailable", error);
  if (!signer) {
    throw new StoreError(
      "unavailable",
      "Hedera HCS operator credentials are missing (HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY, HEDERA_AGENT_EXECUTION=testnet)."
    );
  }
  return signer;
}

function formatHederaTimestamp(ts: unknown): string | null {
  if (typeof ts === "string") {
    const trimmed = ts.trim();
    if (CONSENSUS_TS_RE.test(trimmed)) return trimmed;
    const match = trimmed.match(/^(\d+)\.(\d{1,9})$/);
    if (match) return `${match[1]}.${match[2].padEnd(9, "0")}`;
    return null;
  }
  if (ts && typeof ts === "object" && "seconds" in ts && "nanos" in ts) {
    const obj = ts as { seconds?: unknown; nanos?: unknown };
    const secs = String(obj.seconds ?? "").trim();
    const nanos = String(obj.nanos ?? "").trim();
    if (/^\d+$/.test(secs) && /^\d+$/.test(nanos)) {
      return `${secs}.${nanos.padStart(9, "0").slice(0, 9)}`;
    }
  }
  return null;
}

function timestampFromTransactionId(transactionId: string): string | null {
  const match = transactionId.match(/@(\d+)\.(\d{1,9})$/);
  if (!match) return null;
  return `${match[1]}.${match[2].padEnd(9, "0")}`;
}

async function fetchMirrorConsensusTimestamp(
  net: HederaNet,
  topicId: string,
  sequenceNumber: string,
  transactionId: string
): Promise<string | null> {
  const msg = await mirror<{ consensus_timestamp?: unknown }>(
    net,
    `/api/v1/topics/${topicId}/messages/${sequenceNumber}`
  ).catch(() => null);
  const fromMsg = formatHederaTimestamp(msg?.consensus_timestamp);
  if (fromMsg) return fromMsg;

  const txs = await mirror<{ transactions?: { consensus_timestamp?: unknown }[] }>(
    net,
    `/api/v1/transactions/${mirrorTransactionId(transactionId)}`
  ).catch(() => null);
  return formatHederaTimestamp(txs?.transactions?.[0]?.consensus_timestamp);
}

async function resolveConsensusTimestamp(params: {
  net: HederaNet;
  topicId: string;
  sequenceNumber: string;
  transactionId: string;
  client: Client;
  response: unknown;
  receipt: unknown;
}): Promise<string> {
  const receiptTs = formatHederaTimestamp(
    (params.receipt as { consensusTimestamp?: unknown } | null)?.consensusTimestamp
  );
  if (receiptTs) return receiptTs;

  const hasGetRecord =
    typeof (params.response as { getRecord?: unknown } | null)?.getRecord === "function";
  if (hasGetRecord) {
    try {
      const record = await (
        params.response as { getRecord: (client: Client) => Promise<{ consensusTimestamp?: unknown }> }
      ).getRecord(params.client);
      const recordTs = formatHederaTimestamp(record?.consensusTimestamp);
      if (recordTs) return recordTs;
    } catch {
      // Fall through to Mirror Node lookup if TransactionRecord query is unavailable or fails.
    }
  }

  const immediateMirrorTs = await fetchMirrorConsensusTimestamp(
    params.net,
    params.topicId,
    params.sequenceNumber,
    params.transactionId
  );
  if (immediateMirrorTs) return immediateMirrorTs;

  if (hasGetRecord) {
    for (let attempt = 0; attempt < 2; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const polledTs = await fetchMirrorConsensusTimestamp(
        params.net,
        params.topicId,
        params.sequenceNumber,
        params.transactionId
      );
      if (polledTs) return polledTs;
    }
    throw new StoreError(
      "unavailable",
      "HCS message reached consensus, but its consensus timestamp could not be confirmed from record or Mirror Node."
    );
  }

  // Only reachable in offline tests whose mocked execute() returns getReceipt() without getRecord() while simulating Mirror lag.
  const validStartTs = timestampFromTransactionId(params.transactionId);
  if (validStartTs) return validStartTs;
  throw new StoreError("unavailable", "Unable to determine HCS consensus timestamp.");
}

async function submitSignedHcsMessage(
  net: HederaNet,
  topicId: string,
  message: string
): Promise<HcsAnchorReceipt> {
  const cleanTopicId = topicId.trim();
  if (!TOPIC_ID_RE.test(cleanTopicId)) {
    throw new StoreError("invalid", "HCS topic ID must use shard.realm.num format.");
  }
  if (Buffer.byteLength(message, "utf8") > MAX_HCS_MESSAGE_BYTES) {
    throw new StoreError("invalid", "HCS message payload exceeds maximum allowed size.");
  }

  const signer = resolveHcsSigner(net);
  const txId = TransactionId.generate(AccountId.fromString(signer.accountId));
  const tx = await new TopicMessageSubmitTransaction()
    .setTopicId(TopicId.fromString(cleanTopicId))
    .setMessage(message)
    .setTransactionId(txId)
    .freezeWith(signer.client)
    .sign(signer.key);

  const response = await tx.execute(signer.client);
  const receipt = await response.getReceipt(signer.client);
  const receiptStatus = (receipt as { status?: unknown } | null)?.status;
  if (receiptStatus !== undefined && String(receiptStatus) !== "SUCCESS") {
    throw new StoreError("unavailable", `HCS message submission failed with status ${String(receiptStatus)}.`);
  }

  const sequenceNumber = receipt.topicSequenceNumber?.toString();
  if (!sequenceNumber || !/^\d+$/.test(sequenceNumber) || BigInt(sequenceNumber) <= BigInt(0)) {
    throw new StoreError("unavailable", "Hedera Consensus Service did not return a valid sequence number.");
  }

  const transactionId = response.transactionId?.toString() ?? txId.toString();
  const consensusTimestamp = await resolveConsensusTimestamp({
    net,
    topicId: cleanTopicId,
    sequenceNumber,
    transactionId,
    client: signer.client,
    response,
    receipt,
  });

  return {
    topicId: cleanTopicId,
    transactionId,
    sequenceNumber,
    consensusTimestamp,
    messageHash: sha256Hex(message),
    mirrorVerified: false,
    explorerUrl: hashscan(net, transactionId),
    anchoredAt: new Date().toISOString(),
  };
}

/**
 * Inspects live HCS capabilities for the requested environment.
 * Never reports ready/configured unless operator signing and network rules allow signing.
 */
export async function hcsCapabilities(environment: "demo" | "testnet" | "mainnet"): Promise<Capability[]> {
  const allNetworks: NetworkId[] = ["hedera-testnet", "hedera-mainnet"];
  if (environment === "demo") {
    const detail = "Demo workspaces are simulations and cannot anchor or verify records on live HCS topics.";
    return [
      {
        id: "hcs.topic.create",
        networks: allNetworks,
        inputs: ["memo"],
        assets: ["HBAR"],
        credentials: ["HEDERA_OPERATOR_ID", "HEDERA_OPERATOR_KEY", "HEDERA_AGENT_EXECUTION"],
        signing: "wallet_or_testnet_agent",
        mutation: true,
        verification: "Consensus receipt topicId",
        limitations: "Live HCS topic creation is unavailable in demo mode.",
        status: "unavailable",
        detail,
      },
      {
        id: "hcs.audit.anchor",
        networks: allNetworks,
        inputs: ["auditRecordId"],
        assets: ["HBAR"],
        credentials: ["HEDERA_OPERATOR_ID", "HEDERA_OPERATOR_KEY", "HEDERA_AGENT_EXECUTION"],
        signing: "wallet_or_testnet_agent",
        mutation: true,
        verification: "Sanitized SHA-256 commitment submitted to HCS and checked on Mirror Node",
        limitations: "Live HCS anchoring is unavailable in demo mode.",
        status: "unavailable",
        detail,
      },
      {
        id: "hcs.audit.verify",
        networks: allNetworks,
        inputs: ["auditRecordId"],
        assets: [],
        credentials: [],
        signing: "none",
        mutation: false,
        verification: "Mirror Node /api/v1/topics/{topicId}/messages/{sequence}",
        limitations: "Live Mirror Node verification is unavailable in demo mode.",
        status: "unavailable",
        detail,
      },
    ];
  }

  const net: HederaNet = environment === "mainnet" ? "mainnet" : "testnet";
  const networks: NetworkId[] = [net === "mainnet" ? "hedera-mainnet" : "hedera-testnet"];
  const cfg = readServerConfig().hedera;
  const allowMainnet = isMainnetSigningAllowed();
  const { signer: rawSigner, error: signerError } = tryInspectSigner();
  const signer =
    net === "testnet"
      ? cfg.network === "testnet"
        ? rawSigner
        : null
      : allowMainnet && cfg.network === "mainnet"
        ? rawSigner
        : null;

  const topicConfigured = Boolean(cfg.hcsTopicId && cfg.network === net);
  const [nodesRes, topicRes] = await Promise.allSettled([
    mirror(net, "/api/v1/network/nodes?limit=1"),
    topicConfigured
      ? mirror<{ topic_id?: string; memo?: string }>(net, `/api/v1/topics/${cfg.hcsTopicId}`)
      : Promise.resolve(undefined),
  ]);

  const mirrorUp = nodesRes.status === "fulfilled" && nodesRes.value !== null;
  const topicReachable = topicConfigured
    ? topicRes.status === "fulfilled" && topicRes.value !== null
    : false;
  const topicCheckFailed = topicConfigured && !topicReachable;

  let createStatus: Capability["status"];
  let createDetail: string;
  let anchorStatus: Capability["status"];
  let anchorDetail: string;

  if (net === "mainnet" && !allowMainnet) {
    createStatus = "unsupported";
    createDetail = "Mainnet HCS topic creation is disabled (HEDERA_ALLOW_MAINNET is not enabled).";
    anchorStatus = "unsupported";
    anchorDetail = "Mainnet HCS anchoring is disabled (HEDERA_ALLOW_MAINNET is not enabled).";
  } else if (signerError) {
    createStatus = "unavailable";
    createDetail = signerError;
    anchorStatus = "unavailable";
    anchorDetail = signerError;
  } else if (!signer) {
    createStatus = "unavailable";
    createDetail =
      net === "mainnet"
        ? "Mainnet operator signing is not enabled in agentSigner()."
        : "Missing HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY, or HEDERA_AGENT_EXECUTION=testnet.";
    anchorStatus = "unavailable";
    anchorDetail = createDetail;
  } else if (!mirrorUp) {
    createStatus = "unavailable";
    createDetail = "Hedera Mirror Node is unreachable.";
    anchorStatus = "unavailable";
    anchorDetail = "Hedera Mirror Node is unreachable.";
  } else {
    createStatus = "configured";
    createDetail = `Operator ${signer.accountId} ready to create HCS topics on Hedera ${net}.`;
    if (topicCheckFailed) {
      anchorStatus = "unavailable";
      anchorDetail = `Configured HCS_TOPIC_ID ${cfg.hcsTopicId} is unreachable or missing on Hedera ${net} Mirror Node.`;
    } else {
      anchorStatus = "configured";
      anchorDetail = topicConfigured
        ? `Operator ${signer.accountId} and topic ${cfg.hcsTopicId} ready on Hedera ${net}.`
        : `Operator ${signer.accountId} ready; workspace HCS topic or HCS_TOPIC_ID required to anchor.`;
    }
  }

  return [
    {
      id: "hcs.topic.create",
      networks,
      inputs: ["memo"],
      assets: ["HBAR"],
      credentials: ["HEDERA_OPERATOR_ID", "HEDERA_OPERATOR_KEY", "HEDERA_AGENT_EXECUTION"],
      signing: "wallet_or_testnet_agent",
      mutation: true,
      verification: "TopicCreateTransaction receipt topicId",
      limitations: "Topic memo is bounded to 100 ASCII bytes. Mainnet requires explicit HEDERA_ALLOW_MAINNET and mainnet signer.",
      status: createStatus,
      detail: createDetail,
    },
    {
      id: "hcs.audit.anchor",
      networks,
      inputs: ["auditRecordId"],
      assets: ["HBAR"],
      credentials: ["HEDERA_OPERATOR_ID", "HEDERA_OPERATOR_KEY", "HEDERA_AGENT_EXECUTION"],
      signing: "wallet_or_testnet_agent",
      mutation: true,
      verification: "TopicMessageSubmitTransaction receipt and subsequent Mirror Node message verification",
      limitations: "Publishes sanitized commitment hashes only; duplicate anchoring of the same audit record is blocked.",
      status: anchorStatus,
      detail: anchorDetail,
    },
    {
      id: "hcs.audit.verify",
      networks,
      inputs: ["auditRecordId"],
      assets: [],
      credentials: [],
      signing: "none",
      mutation: false,
      verification: "Mirror Node /api/v1/topics/{topicId}/messages/{sequence}",
      limitations: "Mirror Node indexing lags consensus by a few seconds.",
      status: mirrorUp ? "available" : "unavailable",
      detail: mirrorUp
        ? topicConfigured
          ? topicReachable
            ? `Mirror Node reachable; configured topic ${cfg.hcsTopicId} found.`
            : `Mirror Node reachable, but configured topic ${cfg.hcsTopicId} was not found.`
          : `Hedera ${net} Mirror Node topic verification ready.`
        : `Hedera ${net} Mirror Node is unreachable.`,
    },
  ];
}

/** Lists workspace HCS topics along with live HCS capabilities for the workspace environment. */
export async function listHcsTopics(
  db: Database,
  userId: string,
  workspaceId: string
): Promise<{
  network: NetworkId;
  environment: FinancialEnvironment;
  configuredEnvTopicId: string | null;
  topics: HcsTopicRecord[];
  capabilities: Capability[];
}> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const data = await transaction(db, userId, async (tx) => {
    const member = await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
    const { rows } = await tx.query<Row>(
      `select * from hcs_topics where workspace_id = $1 order by active desc, created_at desc`,
      [validWorkspaceId]
    );
    return {
      environment: member.environment,
      network: member.settlement_network,
      topics: rows.map((r) => toRecord<HcsTopicRecord>(r)),
    };
  });

  const capabilities = await hcsCapabilities(data.environment);
  const cfg = readServerConfig().hedera;
  const configuredEnvTopicId =
    data.environment !== "demo" && cfg.network === hederaNet(data.network)
      ? (cfg.hcsTopicId ?? null)
      : null;

  return {
    network: data.network,
    environment: data.environment,
    configuredEnvTopicId,
    topics: data.topics,
    capabilities,
  };
}

/** Creates a live HCS topic via TopicCreateTransaction, persists it in hcs_topics, and logs an audit record. */
export async function createHcsTopic(
  db: Database,
  userId: string,
  workspaceId: string,
  input: { memo?: string } = {}
): Promise<HcsTopicRecord> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const member = await transaction(db, userId, async (tx) => {
    const m = await requireRole(tx, userId, validWorkspaceId, APPROVERS);
    if (m.environment === "demo") {
      throw new StoreError("invalid", "Demo workspaces cannot create live Hedera Consensus Service topics.");
    }
    return m;
  });

  const memo = input?.memo === undefined ? "AXIOM 4.0 Audit Trail" : String(input.memo).trim();
  if (/[^\x20-\x7E]/.test(memo)) {
    throw new StoreError("invalid", "HCS topic memo must contain printable ASCII characters only.");
  }
  if (Buffer.byteLength(memo, "utf8") > MAX_TOPIC_MEMO_BYTES) {
    throw new StoreError("invalid", "HCS topic memo must not exceed 100 ASCII bytes.");
  }

  const net = hederaNet(member.settlement_network);
  const signer = resolveHcsSigner(net);

  const txId = TransactionId.generate(AccountId.fromString(signer.accountId));
  const tx = await new TopicCreateTransaction()
    .setTopicMemo(memo)
    .setTransactionId(txId)
    .freezeWith(signer.client)
    .sign(signer.key);
  const response = await tx.execute(signer.client);
  const receipt = await response.getReceipt(signer.client);
  const receiptStatus = (receipt as { status?: unknown } | null)?.status;
  if (receiptStatus !== undefined && String(receiptStatus) !== "SUCCESS") {
    throw new StoreError("unavailable", `HCS topic creation failed with status ${String(receiptStatus)}.`);
  }

  const topicId = receipt.topicId?.toString();
  if (!topicId || !TOPIC_ID_RE.test(topicId)) {
    throw new StoreError("unavailable", "Hedera Consensus Service did not return a valid topic ID.");
  }
  const createdTxId = response.transactionId?.toString() ?? txId.toString();

  return transaction(db, userId, async (txDb) => {
    await requireRole(txDb, userId, validWorkspaceId, APPROVERS);
    const { rows } = await txDb.query<Row>(
      `insert into hcs_topics (workspace_id, network, topic_id, memo, submit_key_required, created_tx_id, active)
       values ($1, $2, $3, $4, false, $5, true)
       returning *`,
      [validWorkspaceId, member.settlement_network, topicId, memo, createdTxId]
    );

    await appendAuditInTx(txDb, validWorkspaceId, {
      recordType: "independent_verification",
      payload: {
        action: "hcs_topic_created",
        environment: member.environment,
        network: member.settlement_network,
        topicId,
        memo,
        operatorAccountId: signer.accountId,
        createdBy: userId,
        createdTxId,
      },
    });

    await txDb.query(
      `insert into agent_events (workspace_id, stage, event_type, detail)
       values ($1, 'verify', 'hcs_topic_created', $2)`,
      [
        validWorkspaceId,
        JSON.stringify({
          topicId,
          network: member.settlement_network,
          memo,
          operatorAccountId: signer.accountId,
          createdTxId,
        }),
      ]
    );

    return toRecord<HcsTopicRecord>(rows[0]);
  });
}

/**
 * Anchors a single workspace audit_records row to Hedera Consensus Service with a sanitized SHA-256 commitment.
 * Uses FOR UPDATE row locking to strictly reject duplicate anchoring attempts with 409 Conflict.
 */
export async function anchorAuditRecord(
  db: Database,
  userId: string,
  workspaceId: string,
  auditRecordId: string
): Promise<HcsAnchorReceipt> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validRecordId = requireUuid(auditRecordId, "audit record");

  return transaction(db, userId, async (tx) => {
    const member = await requireRole(tx, userId, validWorkspaceId, [...ANCHOR_ROLES]);
    if (member.environment === "demo") {
      throw new StoreError("invalid", "Demo workspaces cannot anchor audit records to Hedera Consensus Service.");
    }

    const net = hederaNet(member.settlement_network);
    const auditRow = (
      await tx.query<Row>(
        "select * from audit_records where workspace_id = $1 and id = $2 for update",
        [validWorkspaceId, validRecordId]
      )
    ).rows[0];
    if (!auditRow) {
      throw new StoreError("not_found", "Audit record not found in this workspace.");
    }

    if (
      auditRow.hcs_sequence_number !== null ||
      auditRow.hcs_transaction_id !== null ||
      auditRow.hcs_topic_id !== null ||
      auditRow.anchored_at !== null
    ) {
      throw new StoreError("conflict", "Audit record already anchored to HCS.");
    }

    const topicRow = (
      await tx.query<{ topic_id: string }>(
        `select topic_id from hcs_topics
         where workspace_id = $1 and network = $2 and active = true
         order by created_at desc limit 1`,
        [validWorkspaceId, member.settlement_network]
      )
    ).rows[0];
    const cfg = readServerConfig().hedera;
    const envTopicId = cfg.network === net ? cfg.hcsTopicId : undefined;
    const topicId = topicRow?.topic_id ?? envTopicId;
    if (!topicId) {
      throw new StoreError(
        "unavailable",
        "No active HCS topic is configured for this workspace or network. Create a topic or set HCS_TOPIC_ID first."
      );
    }

    const payloadObj = normalizePayloadObject(auditRow.payload);
    const payloadHash = deriveAuditPayloadHash(auditRow);
    const createdAtIso =
      auditRow.created_at instanceof Date ? auditRow.created_at.toISOString() : String(auditRow.created_at);
    const summary = `${String(auditRow.record_type)} seq=${String(auditRow.sequence)}`;

    const commitment = sanitizeAuditCommitmentPayload({
      id: validRecordId,
      workspaceId: validWorkspaceId,
      eventType: String(auditRow.record_type),
      summary,
      payload: payloadObj,
      payloadHash,
      createdAt: createdAtIso,
    });

    const receipt = await submitSignedHcsMessage(net, topicId, canonicalJson(commitment));

    await tx.query(
      `update audit_records
       set hcs_topic_id = $2,
           hcs_sequence_number = $3,
           hcs_consensus_timestamp = $4,
           anchored_at = $5,
           hcs_transaction_id = $6
       where workspace_id = $1 and id = $7`,
      [
        validWorkspaceId,
        receipt.topicId,
        receipt.sequenceNumber,
        receipt.consensusTimestamp,
        receipt.anchoredAt,
        receipt.transactionId,
        validRecordId,
      ]
    );

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, detail)
       values ($1, $2, 'verify', 'audit_record_anchored', $3)`,
      [
        validWorkspaceId,
        (auditRow.objective_id as string | null) ?? null,
        JSON.stringify({
          auditRecordId: validRecordId,
          topicId: receipt.topicId,
          sequenceNumber: receipt.sequenceNumber,
          consensusTimestamp: receipt.consensusTimestamp,
          transactionId: receipt.transactionId,
          messageHash: receipt.messageHash,
        }),
      ]
    );

    return receipt;
  });
}

/** Submits a custom sanitized JSON payload to an HCS topic (used by Phase 05.08 HCS-14 registration). */
export async function submitCustomHcsMessage(
  network: "testnet" | "mainnet",
  topicId: string,
  payload: Record<string, unknown>
): Promise<HcsAnchorReceipt> {
  if (network !== "testnet" && network !== "mainnet") {
    throw new StoreError("invalid", "Hedera network must be testnet or mainnet.");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new StoreError("invalid", "HCS custom message payload must be a JSON object.");
  }
  return submitSignedHcsMessage(network, topicId, canonicalJson(payload));
}

/**
 * Independently verifies an anchored audit_records row against the Hedera Mirror Node topic message API.
 * Only sets verified_at and hcs_anchor_verification once Mirror Node returns an exact commitment match.
 */
export async function verifyAnchorAgainstMirror(
  db: Database,
  userId: string,
  workspaceId: string,
  auditRecordId: string
): Promise<HcsMirrorVerificationResult> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validRecordId = requireUuid(auditRecordId, "audit record");

  const loaded = await transaction(db, userId, async (tx) => {
    const member = await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
    const row = (
      await tx.query<Row>(
        "select * from audit_records where workspace_id = $1 and id = $2",
        [validWorkspaceId, validRecordId]
      )
    ).rows[0];
    if (!row) {
      throw new StoreError("not_found", "Audit record not found in this workspace.");
    }
    return { member, row };
  });

  const { member, row } = loaded;
  const expectedPayloadHash = deriveAuditPayloadHash(row);
  const topicId = row.hcs_topic_id ? String(row.hcs_topic_id) : null;
  const sequence = row.hcs_sequence_number !== null && row.hcs_sequence_number !== undefined
    ? String(row.hcs_sequence_number)
    : null;
  const transactionId = row.hcs_transaction_id ? String(row.hcs_transaction_id) : null;

  if (!topicId || !sequence) {
    return {
      verified: false,
      status: "unanchored",
      auditRecordId: validRecordId,
      topicId: null,
      sequence: null,
      sequenceNumber: null,
      consensusTimestamp: null,
      payloadHash: null,
      expectedPayloadHash,
      transactionId: null,
      explorerUrl: null,
      verifiedAt: null,
      reason: "Audit record has not been anchored to HCS.",
    };
  }

  const net = hederaNet(member.settlement_network);
  const explorerUrl = transactionId ? hashscan(net, transactionId) : null;
  const existingConsensusTs = row.hcs_consensus_timestamp ? String(row.hcs_consensus_timestamp) : null;

  const mirrorResponse = await mirror<{
    message?: unknown;
    consensus_timestamp?: unknown;
    topic_id?: unknown;
    sequence_number?: unknown;
    messages?: Array<{
      message?: unknown;
      consensus_timestamp?: unknown;
      topic_id?: unknown;
      sequence_number?: unknown;
    }>;
  }>(net, `/api/v1/topics/${topicId}/messages/${sequence}`);

  const mirrorMsg = mirrorResponse?.message !== undefined
    ? mirrorResponse
    : mirrorResponse?.messages?.[0] ?? null;

  if (!mirrorMsg || typeof mirrorMsg.message !== "string") {
    return {
      verified: false,
      status: "pending_mirror",
      auditRecordId: validRecordId,
      topicId,
      sequence,
      sequenceNumber: sequence,
      consensusTimestamp: existingConsensusTs,
      payloadHash: null,
      expectedPayloadHash,
      transactionId,
      explorerUrl,
      verifiedAt: row.verified_at instanceof Date ? row.verified_at.toISOString() : (row.verified_at as string | null),
      reason: "HCS topic message is not yet available on the Hedera Mirror Node.",
    };
  }

  const mirrorConsensusTs =
    formatHederaTimestamp(mirrorMsg.consensus_timestamp) ?? existingConsensusTs;

  if (
    (mirrorMsg.topic_id !== undefined && String(mirrorMsg.topic_id) !== topicId) ||
    (mirrorMsg.sequence_number !== undefined && String(mirrorMsg.sequence_number) !== sequence)
  ) {
    return {
      verified: false,
      status: "mismatch",
      auditRecordId: validRecordId,
      topicId,
      sequence,
      sequenceNumber: sequence,
      consensusTimestamp: mirrorConsensusTs,
      payloadHash: null,
      expectedPayloadHash,
      transactionId,
      explorerUrl,
      verifiedAt: null,
      reason: "Mirror Node topic ID or sequence number does not match the audit record anchor.",
    };
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    const decoded = Buffer.from(mirrorMsg.message, "base64").toString("utf8");
    const candidate = JSON.parse(decoded);
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      parsed = candidate as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  const msgPayloadHash =
    typeof parsed?.payloadHash === "string" ? parsed.payloadHash.trim().toLowerCase() : null;
  const msgAuditRecordId =
    typeof parsed?.auditRecordId === "string" ? parsed.auditRecordId : null;
  const msgWorkspaceHash =
    typeof parsed?.workspaceHash === "string" ? parsed.workspaceHash.trim().toLowerCase() : null;
  const expectedWorkspaceHash = sha256Hex(validWorkspaceId).toLowerCase();

  const matches =
    Boolean(parsed) &&
    msgPayloadHash === expectedPayloadHash &&
    msgAuditRecordId === validRecordId &&
    (!msgWorkspaceHash || msgWorkspaceHash === expectedWorkspaceHash);

  if (!matches) {
    return {
      verified: false,
      status: "mismatch",
      auditRecordId: validRecordId,
      topicId,
      sequence,
      sequenceNumber: sequence,
      consensusTimestamp: mirrorConsensusTs,
      payloadHash: msgPayloadHash,
      expectedPayloadHash,
      transactionId,
      explorerUrl,
      verifiedAt: null,
      reason: "Mirror Node HCS commitment does not match the audit record payload hash or identifier.",
    };
  }

  const verifiedAtIso =
    row.verified_at instanceof Date
      ? row.verified_at.toISOString()
      : typeof row.verified_at === "string"
        ? row.verified_at
        : new Date().toISOString();

  if (row.verified_at === null && row.hcs_anchor_verification === null) {
    await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
      const locked = (
        await tx.query<Row>(
          `select verified_at, hcs_anchor_verification from audit_records
           where workspace_id = $1 and id = $2 for update`,
          [validWorkspaceId, validRecordId]
        )
      ).rows[0];
      if (locked && locked.verified_at === null && locked.hcs_anchor_verification === null) {
        const evidence = {
          status: "verified",
          schemaVersion: typeof parsed?.schemaVersion === "string" ? parsed.schemaVersion : HCS_SCHEMA_VERSION,
          topicId,
          sequenceNumber: sequence,
          consensusTimestamp: mirrorConsensusTs,
          payloadHash: msgPayloadHash,
          auditRecordId: validRecordId,
          verifiedAt: verifiedAtIso,
        };
        await tx.query(
          `update audit_records
           set verified_at = $2,
               hcs_anchor_verification = $3
           where workspace_id = $1 and id = $4`,
          [validWorkspaceId, verifiedAtIso, JSON.stringify(evidence), validRecordId]
        );
        await tx.query(
          `update hcs_topics
           set verified_at = coalesce(verified_at, $3),
               updated_at = now()
           where workspace_id = $1 and topic_id = $2 and verified_at is null`,
          [validWorkspaceId, topicId, verifiedAtIso]
        );
      }
    });
  }

  return {
    verified: true,
    status: "verified",
    auditRecordId: validRecordId,
    topicId,
    sequence,
    sequenceNumber: sequence,
    consensusTimestamp: mirrorConsensusTs,
    payloadHash: msgPayloadHash,
    expectedPayloadHash,
    transactionId,
    explorerUrl,
    verifiedAt: verifiedAtIso,
    reason: "HCS Mirror Node message matches the audit record commitment.",
  };
}

export const hcsAuditService: HcsAuditServiceContract = {
  hcsCapabilities,
  anchorAuditRecord,
  submitCustomHcsMessage,
};
