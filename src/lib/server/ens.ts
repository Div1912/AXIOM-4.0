import "server-only";
import { createPublicClient, getAddress, http, isAddress, recoverMessageAddress, verifyMessage } from "viem";
import { mainnet } from "viem/chains";
import { normalize } from "viem/ens";
import { readServerConfig } from "@/lib/server/config";
import {
  assertExternalHttpsUrl,
  parseExactBaseUnits,
  sha256Hex,
  type EnsTrustServiceContract,
} from "@/lib/server/contracts";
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
import { appendAuditInTx, canonicalJson } from "@/lib/server/store";
import { clearWorldModelCache } from "@/lib/server/world-model";
import type {
  BaseUnits,
  EnsResolvedProvider,
  EvidenceProviderRecord,
  EvidenceRecord,
  IsoTimestamp,
  SignedEvidenceEnvelope,
  WorkspaceRole,
} from "@/types/finance";

type Row = Record<string, unknown>;

export const DEFAULT_ENS_RPC_URL = "https://ethereum-rpc.publicnode.com";

export const ENS_TXT_KEYS = [
  "url",
  "com.axiom.endpoint",
  "agent-endpoint",
  "agent-context",
  "agent-registration",
  "payment-preferences",
  "pubkey",
  "avatar",
] as const;

export const ENS_STANDARDS_NOTE =
  "Ethereum L1 ENS resolution uses finalized ENSIP-1/5/10/15 & Universal Resolver standards. " +
  "ENSv2 (namechain/L2 migration) is not assumed active on L1 RPC. " +
  "ENSIP-25 (agent-registration), ENSIP-26 (agent-context / agent-endpoint), and ENSIP-31 (payment-preferences) " +
  "are treated strictly as draft / application-level extensions, never finalized L1 protocol standards.";

const DB_ENS_NAME_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const SIG_HEX_RE = /^0x[0-9a-f]{130,}$/i;
const GOVERNANCE_ROLES: WorkspaceRole[] = ["owner", "approver", "operator"];

export interface EnsClient {
  getEnsAddress(args: { name: string }): Promise<`0x${string}` | null>;
  getEnsName(args: { address: `0x${string}` }): Promise<string | null>;
  getEnsResolver(args: { name: string }): Promise<`0x${string}` | null>;
  getEnsText(args: { name: string; key: string }): Promise<string | null>;
}

export interface DraftStandardLabel {
  standard: "ENSIP-25" | "ENSIP-26" | "ENSIP-31";
  status: "draft";
  classification: "draft_application_extension";
  key: string;
  observed: boolean;
}

export interface EnsResolutionResult extends EnsResolvedProvider {
  textRecords: Record<string, string | null>;
  standardsNote: string;
  draftStandards: DraftStandardLabel[];
  rpcError: string | null;
}

export interface ProviderRecord extends EvidenceProviderRecord {
  ensMetadata: Record<string, unknown>;
  paymentDestination: string | null;
  paymentNetwork: string | null;
  supportedStandards: string[];
  revocationReason: string | null;
  isRevoked: boolean;
  effectiveStatus: "authorized" | "revoked" | "restricted" | "pending";
  reverseEnsName: string | null;
  reverseMatch: boolean;
  lastResolvedAt: IsoTimestamp | null;
  standardsNote: string;
}

export interface SignedEvidenceRecord extends EvidenceRecord {
  payload: Record<string, unknown> | null;
  providerSignature: string | null;
  signerAddress: string | null;
  schemaVersion: string | null;
  currentStatus?: string;
  verified: boolean;
  ensSnapshot?: Record<string, unknown>;
}

export interface RegisterProviderInput {
  ensName: string;
  serviceCategory?: string;
  endpoint?: string;
  authorizationScope?: string;
  maxPriceUsdc?: BaseUnits;
  paymentNetwork?: string | null;
  probeLive?: boolean;
}

export interface SetProviderAuthorizationInput {
  status?: "authorized" | "untrusted" | "revoked" | "restricted" | "pending";
  maxPriceUsdc?: BaseUnits;
  authorizationScope?: string;
  reason?: string;
}

export interface RevocationInvalidationReport {
  invalidatedStrategyIds: string[];
  revokedAuthorizationIds: string[];
  blockedRunIds: string[];
  cancelledX402PaymentIds: string[];
  releasedAllocationIds: string[];
  historicalEvidencePreserved: true;
  auditRecordId: string;
}

function createEnsPublicClient(rpcUrl: string): EnsClient {
  return createPublicClient({
    chain: mainnet,
    transport: http(rpcUrl, {
      timeout: 5_000,
      retryCount: 0,
      fetchOptions: { redirect: "manual" },
      onFetchResponse: async (res) => {
        if (res.status >= 300 && res.status < 400) {
          await res.body?.cancel().catch(() => {});
          throw new StoreError(
            "forbidden",
            "HTTP redirects from external ENS RPC endpoints are blocked by SSRF policy."
          );
        }
      },
    }),
    batch: { multicall: true },
  });
}

function findBlockingStoreError(err: unknown): StoreError | null {
  let cur: unknown = err;
  for (let i = 0; i < 6 && cur && typeof cur === "object"; i++) {
    if (cur instanceof StoreError && (cur.code === "forbidden" || cur.code === "invalid")) {
      return cur;
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  return null;
}

function emptyTextRecords(): Record<string, string | null> {
  return Object.fromEntries(ENS_TXT_KEYS.map((key) => [key, null]));
}

function buildDraftStandardLabels(records: Record<string, string | null>): DraftStandardLabel[] {
  return [
    {
      standard: "ENSIP-25",
      status: "draft",
      classification: "draft_application_extension",
      key: "agent-registration",
      observed: Boolean(records["agent-registration"]),
    },
    {
      standard: "ENSIP-26",
      status: "draft",
      classification: "draft_application_extension",
      key: "agent-context / agent-endpoint",
      observed: Boolean(records["agent-context"] || records["agent-endpoint"]),
    },
    {
      standard: "ENSIP-31",
      status: "draft",
      classification: "draft_application_extension",
      key: "payment-preferences",
      observed: Boolean(records["payment-preferences"]),
    },
  ];
}

function normalizeAndValidateEnsName(ensName: string): { raw: string; normalized: string } {
  if (typeof ensName !== "string") {
    throw new StoreError("invalid", "ENS name must be a non-empty string.");
  }
  const trimmed = ensName.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    throw new StoreError("invalid", "ENS name must be a non-empty domain without whitespace.");
  }
  const labels = trimmed.split(".");
  if (labels.length < 2 || labels.some((label) => label.length === 0)) {
    throw new StoreError("invalid", "ENS name must include at least two non-empty labels (e.g. oracle.eth).");
  }
  let normalized: string;
  try {
    normalized = normalize(trimmed);
  } catch {
    throw new StoreError("invalid", "ENS name failed ENSIP-15 UTS-46 normalization.");
  }
  const normLabels = normalized.split(".");
  if (!normalized || normLabels.length < 2 || normLabels.some((label) => label.length === 0)) {
    throw new StoreError("invalid", "Normalized ENS name is invalid.");
  }
  return { raw: trimmed, normalized };
}

function parsePaymentPreferences(
  raw: string | null,
  fallbackAddress: `0x${string}` | null
): { destination: `0x${string}` | null; network: string | null } {
  if (!raw) return { destination: fallbackAddress, network: null };
  const trimmed = raw.trim();
  if (!trimmed) return { destination: fallbackAddress, network: null };

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const rawAddr =
        typeof parsed.address === "string"
          ? parsed.address
          : typeof parsed.payTo === "string"
            ? parsed.payTo
            : typeof parsed.recipient === "string"
              ? parsed.recipient
              : null;
      const rawNet =
        typeof parsed.network === "string"
          ? parsed.network
          : typeof parsed.chain === "string"
            ? parsed.chain
            : typeof parsed.chainId === "number" || typeof parsed.chainId === "string"
              ? `eip155:${parsed.chainId}`
              : null;
      return {
        destination: rawAddr && isAddress(rawAddr) ? getAddress(rawAddr) : fallbackAddress,
        network: rawNet?.trim() || null,
      };
    } catch {
      return { destination: fallbackAddress, network: null };
    }
  }

  const caipMatch = trimmed.match(/^([a-z0-9-]+:[a-z0-9-]+):(0x[0-9a-fA-F]{40})$/);
  if (caipMatch && isAddress(caipMatch[2])) {
    return {
      destination: getAddress(caipMatch[2]),
      network: caipMatch[1],
    };
  }

  if (isAddress(trimmed)) {
    return { destination: getAddress(trimmed), network: null };
  }

  return { destination: fallbackAddress, network: null };
}

async function validateResolvedEndpointCandidate(
  candidate: string | null,
  notes: string[]
): Promise<string | null> {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    const validUrl = await assertExternalHttpsUrl(trimmed);
    return validUrl.toString();
  } catch (err) {
    if (err instanceof StoreError && err.code === "unavailable") {
      notes.push(`Resolved TXT endpoint (${trimmed}) could not be verified by DNS (${err.message}).`);
      return null;
    }
    throw err;
  }
}

/** Resolves ENS forward address, reverse primary name, resolver, and ENSIP-5/25/26/31 text records on Ethereum L1. */
export async function resolveProviderEns(
  ensName: string,
  options?: { rpcUrl?: string; client?: EnsClient }
): Promise<EnsResolutionResult> {
  const { raw, normalized } = normalizeAndValidateEnsName(ensName);
  const checkedAt = new Date().toISOString();
  let client = options?.client;
  if (!client) {
    const rawRpcUrl =
      options?.rpcUrl !== undefined
        ? options.rpcUrl
        : (readServerConfig().ens.rpcUrl ?? DEFAULT_ENS_RPC_URL);
    const validatedRpc = await assertExternalHttpsUrl(rawRpcUrl);
    client = createEnsPublicClient(validatedRpc.toString());
  }

  let rawAddress: `0x${string}` | null = null;
  let resolverAddress: `0x${string}` | null = null;

  try {
    const [addr, resolver] = await Promise.all([
      client.getEnsAddress({ name: normalized }),
      client.getEnsResolver({ name: normalized }).catch(() => null),
    ]);
    rawAddress = addr && isAddress(addr) ? getAddress(addr) : null;
    resolverAddress = resolver && isAddress(resolver) ? getAddress(resolver) : null;
  } catch (err) {
    const blocking = findBlockingStoreError(err);
    if (blocking) throw blocking;
    const reason = err instanceof Error ? err.message : "RPC call failed";
    const textRecords = emptyTextRecords();
    return {
      ensName: raw,
      normalizedName: normalized,
      resolvedAddress: null,
      reverseName: null,
      reverseMatch: false,
      resolverAddress: null,
      ensStatus: "unresolved",
      ensVersionNote: ENS_STANDARDS_NOTE,
      standardsNote: ENS_STANDARDS_NOTE,
      endpoint: null,
      paymentDestination: null,
      paymentNetwork: null,
      agentContext: null,
      agentRegistryRef: null,
      draftStandardsUsed: [],
      draftStandards: buildDraftStandardLabels(textRecords),
      applicationExtensions: [],
      textRecords,
      checkedAt,
      detail: `Ethereum L1 ENS RPC query failed for ${normalized}: ${reason}.`,
      rpcError: reason,
    };
  }

  let reverseName: string | null = null;
  let reverseMatch = false;
  if (rawAddress) {
    try {
      const rev = await client.getEnsName({ address: rawAddress });
      if (rev && rev.trim()) {
        reverseName = rev.trim();
        try {
          reverseMatch = normalize(reverseName) === normalized;
        } catch {
          reverseMatch = false;
        }
      }
    } catch {
      reverseName = null;
      reverseMatch = false;
    }
  }

  const textRecords = emptyTextRecords();
  if (rawAddress || resolverAddress) {
    const pairs = await Promise.all(
      ENS_TXT_KEYS.map(async (key) => {
        const value = await client.getEnsText({ name: normalized, key }).catch(() => null);
        return [key, typeof value === "string" && value.trim() ? value.trim() : null] as const;
      })
    );
    for (const [key, value] of pairs) {
      textRecords[key] = value;
    }
  }

  // Validate any resolved provider endpoint via SSRF protection; block loopback/private/non-HTTPS targets fail-closed.
  const endpointNotes: string[] = [];
  let endpoint: string | null = null;
  const endpointCandidates = [
    textRecords["com.axiom.endpoint"],
    textRecords["agent-endpoint"],
    textRecords["url"],
  ];
  for (const candidate of endpointCandidates) {
    if (!candidate) continue;
    const validated = await validateResolvedEndpointCandidate(candidate, endpointNotes);
    if (!endpoint && validated) {
      endpoint = validated;
    }
  }

  const draftStandards = buildDraftStandardLabels(textRecords);
  const draftStandardsUsed = draftStandards
    .filter((entry) => entry.observed)
    .map((entry) => `${entry.standard} (draft)`);

  const applicationExtensions: string[] = [];
  if (textRecords["com.axiom.endpoint"]) applicationExtensions.push("com.axiom.endpoint");
  if (textRecords["agent-endpoint"]) applicationExtensions.push("agent-endpoint");
  if (textRecords["agent-context"]) applicationExtensions.push("agent-context");
  if (textRecords["pubkey"]) applicationExtensions.push("pubkey");

  const payment = parsePaymentPreferences(textRecords["payment-preferences"], rawAddress);
  const ensStatus: EnsResolvedProvider["ensStatus"] = rawAddress ? "resolved" : "unresolved";

  const detailParts: string[] = [];
  if (!rawAddress) {
    detailParts.push(`No Ethereum address resolved for ${normalized} on Ethereum L1 ENS.`);
  } else if (!reverseMatch) {
    detailParts.push(
      `Resolved ${normalized} to ${rawAddress}; reverse primary name ${
        reverseName ? `(${reverseName}) does not match` : "is unset"
      }.`
    );
  } else {
    detailParts.push(`Resolved ${normalized} to ${rawAddress} with verified reverse primary name match.`);
  }
  detailParts.push(...endpointNotes);

  return {
    ensName: raw,
    normalizedName: normalized,
    resolvedAddress: rawAddress,
    reverseName,
    reverseMatch,
    resolverAddress,
    ensStatus,
    ensVersionNote: ENS_STANDARDS_NOTE,
    standardsNote: ENS_STANDARDS_NOTE,
    endpoint,
    paymentDestination: payment.destination,
    paymentNetwork: payment.network,
    agentContext: textRecords["agent-context"],
    agentRegistryRef: textRecords["agent-registration"],
    draftStandardsUsed,
    draftStandards,
    applicationExtensions,
    textRecords,
    checkedAt,
    detail: detailParts.join(" "),
    rpcError: null,
  };
}

function toProviderRecord(row: Row): ProviderRecord {
  const base = toRecord<
    EvidenceProviderRecord & {
      ensMetadata?: Record<string, unknown>;
      paymentDestination?: string | null;
      paymentNetwork?: string | null;
      supportedStandards?: string[];
      revocationReason?: string | null;
    }
  >(row);
  const ensMetadata =
    base.ensMetadata && typeof base.ensMetadata === "object" && !Array.isArray(base.ensMetadata)
      ? base.ensMetadata
      : {};
  const isRevoked = base.revokedAt !== null;
  const effectiveStatus: ProviderRecord["effectiveStatus"] = isRevoked
    ? "revoked"
    : base.authorizationStatus;

  return {
    ...base,
    ensMetadata,
    paymentDestination: base.paymentDestination ?? null,
    paymentNetwork: base.paymentNetwork ?? null,
    supportedStandards: Array.isArray(base.supportedStandards) ? base.supportedStandards : [],
    revocationReason: base.revocationReason ?? null,
    isRevoked,
    effectiveStatus,
    reverseEnsName: typeof ensMetadata.reverseName === "string" ? ensMetadata.reverseName : null,
    reverseMatch: Boolean(ensMetadata.reverseMatch),
    lastResolvedAt:
      typeof ensMetadata.lastResolvedAt === "string" ? ensMetadata.lastResolvedAt : base.verifiedAt,
    standardsNote:
      typeof ensMetadata.standardsNote === "string" ? ensMetadata.standardsNote : ENS_STANDARDS_NOTE,
  };
}

function toSignedEvidenceRecord(row: Row): SignedEvidenceRecord {
  const base = toRecord<
    EvidenceRecord & {
      payload?: Record<string, unknown> | null;
      providerSignature?: string | null;
      signerAddress?: string | null;
      schemaVersion?: string | null;
      currentStatus?: string;
    }
  >(row);
  return {
    ...base,
    payload: base.payload ?? null,
    providerSignature: base.providerSignature ?? null,
    signerAddress: base.signerAddress ?? null,
    schemaVersion: base.schemaVersion ?? null,
    verified: base.verificationStatus === "valid" && base.invalidatedAt === null,
  };
}

function buildEnsMetadataPayload(resolution: EnsResolutionResult): Record<string, unknown> {
  return {
    normalizedName: resolution.normalizedName,
    reverseName: resolution.reverseName,
    reverseMatch: resolution.reverseMatch,
    resolverAddress: resolution.resolverAddress?.toLowerCase() ?? null,
    resolvedEndpoint: resolution.endpoint,
    textRecords: resolution.textRecords,
    agentContext: resolution.agentContext,
    agentRegistryRef: resolution.agentRegistryRef,
    ensVersionNote: resolution.ensVersionNote,
    standardsNote: resolution.standardsNote,
    draftStandardsUsed: resolution.draftStandardsUsed,
    draftStandards: resolution.draftStandards,
    applicationExtensions: resolution.applicationExtensions,
    lastResolvedAt: resolution.checkedAt,
    detail: resolution.detail,
    rpcError: resolution.rpcError,
  };
}

function buildSupportedStandardsList(resolution: EnsResolutionResult): string[] {
  if (resolution.ensStatus !== "resolved") {
    return [...resolution.draftStandardsUsed];
  }
  return ["ENSIP-1", "ENSIP-5", "ENSIP-10", "ENSIP-15", ...resolution.draftStandardsUsed];
}

export async function listProviders(
  db: Database,
  userId: string,
  workspaceId: string
): Promise<ProviderRecord[]> {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const { rows } = await tx.query<Row>(
      `select * from evidence_providers
       where workspace_id = $1
       order by updated_at desc, created_at desc`,
      [workspaceId]
    );
    return rows.map(toProviderRecord);
  });
}

export async function getProviderWithEvidence(
  db: Database,
  userId: string,
  workspaceId: string,
  providerId: string
): Promise<{ provider: ProviderRecord; evidence: SignedEvidenceRecord[] }> {
  const validProviderId = requireUuid(providerId, "provider");
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const providerRow = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and id = $2",
        [workspaceId, validProviderId]
      )
    ).rows[0];
    if (!providerRow) {
      throw new StoreError("not_found", "Evidence provider not found in this workspace.");
    }
    const evidenceRows = (
      await tx.query<Row>(
        `select e.*, v.current_status
         from evidence_records e
         join evidence_validity v on v.id = e.id
         where e.workspace_id = $1 and e.provider_id = $2
         order by e.acquired_at desc
         limit 50`,
        [workspaceId, validProviderId]
      )
    ).rows;
    return {
      provider: toProviderRecord(providerRow),
      evidence: evidenceRows.map(toSignedEvidenceRecord),
    };
  });
}

/** Registers or refreshes an evidence provider using real L1 ENS resolution and SSRF-validated endpoints. */
export async function registerOrRefreshProvider(
  db: Database,
  userId: string,
  workspaceId: string,
  input: RegisterProviderInput,
  options?: { rpcUrl?: string; client?: EnsClient }
): Promise<ProviderRecord> {
  const { normalized } = normalizeAndValidateEnsName(input.ensName);
  if (!DB_ENS_NAME_RE.test(normalized)) {
    throw new StoreError(
      "invalid",
      "ENS name must use lowercase ASCII letters, digits, hyphens, and dot-separated labels."
    );
  }

  const maxPriceUsdc =
    input.maxPriceUsdc !== undefined
      ? parseExactBaseUnits(input.maxPriceUsdc, "maxPriceUsdc", true)
      : undefined;

  let explicitEndpoint: string | undefined;
  if (input.endpoint !== undefined) {
    const trimmedEp = input.endpoint.trim();
    if (!trimmedEp) {
      throw new StoreError("invalid", "Provider endpoint cannot be blank.");
    }
    explicitEndpoint = (await assertExternalHttpsUrl(trimmedEp)).toString();
  }

  const existing = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    return (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and ens_name = $2",
        [workspaceId, normalized]
      )
    ).rows[0];
  });

  let resolution: EnsResolutionResult;
  if (input.probeLive === false) {
    const textRecords = emptyTextRecords();
    resolution = {
      ensName: normalized,
      normalizedName: normalized,
      resolvedAddress: null,
      reverseName: null,
      reverseMatch: false,
      resolverAddress: null,
      ensStatus: "unresolved",
      ensVersionNote: ENS_STANDARDS_NOTE,
      standardsNote: ENS_STANDARDS_NOTE,
      endpoint: null,
      paymentDestination: null,
      paymentNetwork: null,
      agentContext: null,
      agentRegistryRef: null,
      draftStandardsUsed: [],
      draftStandards: buildDraftStandardLabels(textRecords),
      applicationExtensions: [],
      textRecords,
      checkedAt: new Date().toISOString(),
      detail: "Live ENS resolution probe was skipped; identity remains unverified.",
      rpcError: null,
    };
  } else {
    resolution = await resolveProviderEns(normalized, options);
  }

  const effectiveEndpoint =
    explicitEndpoint ?? resolution.endpoint ?? (existing?.endpoint as string | undefined) ?? null;
  if (!effectiveEndpoint) {
    throw new StoreError(
      "invalid",
      "Provider registration requires a verified HTTPS endpoint via ENS TXT records or explicit https:// endpoint."
    );
  }
  await assertExternalHttpsUrl(effectiveEndpoint);

  const dbEnsStatus: EvidenceProviderRecord["ensStatus"] =
    resolution.ensStatus === "resolved" && resolution.resolvedAddress
      ? "resolved"
      : resolution.ensStatus;
  const dbResolvedAddress =
    dbEnsStatus === "resolved" && resolution.resolvedAddress
      ? resolution.resolvedAddress.toLowerCase()
      : null;
  const dbVerifiedAt = dbEnsStatus === "resolved" ? resolution.checkedAt : null;
  const dbPaymentDestination =
    dbEnsStatus === "resolved" && (resolution.paymentDestination || dbResolvedAddress)
      ? (resolution.paymentDestination ?? dbResolvedAddress)!.toLowerCase()
      : null;
  const dbPaymentNetwork =
    input.paymentNetwork !== undefined
      ? input.paymentNetwork
      : (resolution.paymentNetwork ?? (existing?.payment_network as string | null) ?? null);
  const serviceCategory =
    input.serviceCategory?.trim() ||
    (existing?.service_category as string | undefined) ||
    "Risk & Attestation";
  const authorizationScope =
    input.authorizationScope !== undefined
      ? input.authorizationScope.trim()
      : ((existing?.authorization_scope as string | undefined) ?? "");
  const effectiveMaxPrice =
    maxPriceUsdc ?? (existing?.max_price_usdc as string | undefined) ?? "0";
  const ensMetadata = buildEnsMetadataPayload(resolution);
  const supportedStandards = buildSupportedStandardsList(resolution);

  const existingAuthStatus = existing?.authorization_status as EvidenceProviderRecord["authorizationStatus"] | undefined;
  const bindingChanged = Boolean(
    existing &&
      existingAuthStatus === "authorized" &&
      (existing.resolved_address !== dbResolvedAddress ||
        existing.payment_destination !== dbPaymentDestination ||
        existing.endpoint !== effectiveEndpoint)
  );

  const provider = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);

    const lockedExisting = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and ens_name = $2 for update",
        [workspaceId, normalized]
      )
    ).rows[0];

    if (lockedExisting) {
      const existingPrice = BigInt(String(lockedExisting.max_price_usdc ?? "0"));
      if (maxPriceUsdc !== undefined && BigInt(maxPriceUsdc) > existingPrice) {
        throw new StoreError(
          "forbidden",
          "Cannot escalate maxPriceUsdc on an existing provider via registration refresh; approver authorization is required."
        );
      }
      if (
        input.authorizationScope !== undefined &&
        input.authorizationScope.trim() !== String(lockedExisting.authorization_scope ?? "")
      ) {
        throw new StoreError(
          "forbidden",
          "Cannot modify authorizationScope on an existing provider via registration refresh; approver authorization is required."
        );
      }
    }

    const effectiveBindingChanged = Boolean(
      lockedExisting &&
        lockedExisting.authorization_status === "authorized" &&
        (lockedExisting.resolved_address !== dbResolvedAddress ||
          lockedExisting.payment_destination !== dbPaymentDestination ||
          lockedExisting.endpoint !== effectiveEndpoint ||
          !resolution.reverseMatch)
    );

    const { rows } = await tx.query<Row>(
      `insert into evidence_providers (
         workspace_id, ens_name, resolved_address, service_category, endpoint,
         authorization_scope, authorization_status, ens_status, max_price_usdc,
         verified_at, ens_metadata, payment_destination, payment_network, supported_standards
       )
       values ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9, $10, $11, $12, $13)
       on conflict (workspace_id, ens_name) do update set
         resolved_address = excluded.resolved_address,
         service_category = excluded.service_category,
         endpoint = excluded.endpoint,
         authorization_scope = evidence_providers.authorization_scope,
         authorization_status = case when $14 then 'pending' else evidence_providers.authorization_status end,
         ens_status = excluded.ens_status,
         max_price_usdc = evidence_providers.max_price_usdc,
         verified_at = excluded.verified_at,
         ens_metadata = excluded.ens_metadata,
         payment_destination = excluded.payment_destination,
         payment_network = excluded.payment_network,
         supported_standards = excluded.supported_standards,
         updated_at = now()
       returning *`,
      [
        workspaceId,
        normalized,
        dbResolvedAddress,
        serviceCategory,
        effectiveEndpoint,
        authorizationScope,
        dbEnsStatus,
        effectiveMaxPrice,
        dbVerifiedAt,
        JSON.stringify(ensMetadata),
        dbPaymentDestination,
        dbPaymentNetwork,
        supportedStandards,
        effectiveBindingChanged || bindingChanged,
      ]
    );

    const rec = toProviderRecord(rows[0]);
    if (effectiveBindingChanged) {
      await appendAuditInTx(tx, workspaceId, {
        recordType: "independent_verification",
        payload: {
          eventType: "provider_authorization_reset_on_ens_change",
          providerId: rec.id,
          ensName: rec.ensName,
          previousResolvedAddress: lockedExisting?.resolved_address ?? null,
          nextResolvedAddress: dbResolvedAddress,
          previousEndpoint: lockedExisting?.endpoint ?? null,
          nextEndpoint: effectiveEndpoint,
        },
      });
    }
    await tx.query(
      `insert into agent_events (workspace_id, stage, event_type, detail)
       values ($1, 'investigate', $2, $3)`,
      [
        workspaceId,
        lockedExisting ? "provider_ens_refreshed" : "provider_registered",
        JSON.stringify({
          providerId: rec.id,
          ensName: rec.ensName,
          ensStatus: rec.ensStatus,
          reverseMatch: resolution.reverseMatch,
          authorizationReset: effectiveBindingChanged,
        }),
      ]
    );
    return rec;
  });
  clearWorldModelCache(workspaceId);
  return provider;
}

export async function refreshProviderEnsById(
  db: Database,
  userId: string,
  workspaceId: string,
  providerId: string,
  options?: { rpcUrl?: string; client?: EnsClient }
): Promise<ProviderRecord> {
  const validProviderId = requireUuid(providerId, "provider");
  const existing = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const row = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and id = $2",
        [workspaceId, validProviderId]
      )
    ).rows[0];
    if (!row) throw new StoreError("not_found", "Evidence provider not found in this workspace.");
    return row;
  });

  return registerOrRefreshProvider(
    db,
    userId,
    workspaceId,
    {
      ensName: String(existing.ens_name),
      serviceCategory: String(existing.service_category),
      authorizationScope: String(existing.authorization_scope),
      maxPriceUsdc: String(existing.max_price_usdc),
      paymentNetwork: (existing.payment_network as string | null) ?? null,
      probeLive: true,
    },
    options
  );
}

async function applyProviderRevocationInvalidation(
  tx: Tx,
  workspaceId: string,
  providerRow: Row,
  revocationReason: string,
  requestedStatus: "revoked" | "untrusted",
  nextDbStatus: "restricted"
): Promise<RevocationInvalidationReport> {
  const providerId = String(providerRow.id);
  const ensName = String(providerRow.ens_name);

  // 1. Identify linked objectives via historical evidence or x402 payments without mutating signed evidence_records.
  const evidenceObjectives = (
    await tx.query<{ objective_id: string | null }>(
      `select distinct objective_id from evidence_records
       where workspace_id = $1 and provider_id = $2 and objective_id is not null`,
      [workspaceId, providerId]
    )
  ).rows
    .map((r) => r.objective_id)
    .filter((id): id is string => Boolean(id));

  const paymentObjectives = (
    await tx.query<{ objective_id: string | null }>(
      `select distinct objective_id from x402_payments
       where workspace_id = $1 and provider_id = $2 and objective_id is not null`,
      [workspaceId, providerId]
    )
  ).rows
    .map((r) => r.objective_id)
    .filter((id): id is string => Boolean(id));

  // 2. Cancel unexecuted x402 payments in pre-settlement states (never touch settling/settled/uncertain).
  const cancelledPayments = (
    await tx.query<{ id: string }>(
      `update x402_payments
       set status = 'cancelled', error = $3, updated_at = now()
       where workspace_id = $1 and provider_id = $2
         and status in ('authorized', 'verifying', 'verified')
       returning id`,
      [workspaceId, providerId, revocationReason]
    )
  ).rows.map((r) => String(r.id));

  // 3. Invalidate unexecuted strategies citing evidence from this revoked provider.
  const invalidatedStrategies = (
    await tx.query<{ id: string; objective_id: string }>(
      `update strategies s
       set verification = 'failed', verified_at = null
       where s.workspace_id = $1
         and s.verification = 'passed'
         and exists (
           select 1 from strategy_evidence se
           join evidence_records er on er.id = se.evidence_id
           where se.strategy_id = s.id and er.provider_id = $2
         )
         and not exists (
           select 1 from executions x
           where x.strategy_id = s.id and x.status not in ('failed', 'cancelled')
         )
       returning s.id, s.objective_id`,
      [workspaceId, providerId]
    )
  ).rows;
  const invalidatedStrategyIds = invalidatedStrategies.map((r) => String(r.id));

  // 4. Revoke unexecuted authorizations tied to those invalidated strategies.
  const revokedAuthIds = invalidatedStrategyIds.length
    ? (
        await tx.query<{ id: string }>(
          `update authorizations a
           set revoked_at = coalesce(a.revoked_at, now())
           where a.workspace_id = $1
             and a.revoked_at is null
             and a.strategy_id = any($2::uuid[])
             and not exists (
               select 1 from executions x
               where x.authorization_id = a.id and x.status not in ('failed', 'cancelled')
             )
           returning a.id`,
          [workspaceId, invalidatedStrategyIds]
        )
      ).rows.map((r) => String(r.id))
    : [];

  const affectedObjectiveIds = Array.from(
    new Set([
      ...evidenceObjectives,
      ...paymentObjectives,
      ...invalidatedStrategies.map((r) => String(r.objective_id)),
    ])
  );

  // 5. Block queued/running/waiting unexecuted agent_runs & pending/running tasks referencing this provider or affected objectives.
  const candidateRuns = (
    await tx.query<Row>(
      `select r.* from agent_runs r
       where r.workspace_id = $1
         and r.status in ('queued', 'running', 'waiting')
         and not exists (
           select 1 from executions x
           where x.objective_id = r.objective_id and x.status in ('executing', 'recovering', 'settled')
         )
         and (
           r.objective_id = any($2::uuid[])
           or r.result::text like $3
           or r.result::text like $4
           or exists (
             select 1 from agent_tasks t
             where t.run_id = r.id and (t.result::text like $3 or t.result::text like $4)
           )
         )
       for update`,
      [workspaceId, affectedObjectiveIds, `%${providerId}%`, `%${ensName}%`]
    )
  ).rows;

  const blockedRunIds: string[] = [];
  const blockFailure = {
    code: "provider_revoked",
    message: revocationReason,
    retryable: false,
  };
  for (const runRow of candidateRuns) {
    const runId = String(runRow.id);
    const updatedRun = (
      await tx.query<{ event_count: number; stage: string; objective_id: string }>(
        `update agent_runs
         set status = 'blocked',
             failure = $2,
             result = coalesce(result, '{}'::jsonb) || $3::jsonb,
             event_count = event_count + 1,
             updated_at = now()
         where id = $1
         returning event_count, stage, objective_id`,
        [
          runId,
          JSON.stringify(blockFailure),
          JSON.stringify({
            settlement: "not_performed",
            blockedBy: "provider_revoked",
            revokedProviderId: providerId,
            revokedEnsName: ensName,
          }),
        ]
      )
    ).rows[0];

    await tx.query(
      `update agent_tasks
       set status = 'blocked',
           lease_expires_at = null,
           fence = fence + 1,
           error = $2,
           updated_at = now()
       where run_id = $1 and status in ('pending', 'running')`,
      [runId, JSON.stringify(blockFailure)]
    );

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, run_id, run_seq, stage, event_type, detail)
       values ($1, $2, $3, $4, $5, 'run_blocked', $6)`,
      [
        workspaceId,
        updatedRun.objective_id,
        runId,
        updatedRun.event_count,
        updatedRun.stage,
        JSON.stringify({
          status: "blocked",
          code: "provider_revoked",
          providerId,
          ensName,
          message: revocationReason,
        }),
      ]
    );
    blockedRunIds.push(runId);
  }

  // 6. Release unexecuted reserved capital_allocations on affected objectives (never touch committed/in_flight/finalized).
  const releasedAllocations = affectedObjectiveIds.length
    ? (
        await tx.query<{ id: string }>(
          `update capital_allocations
           set state = 'released', updated_at = now()
           where workspace_id = $1
             and state = 'reserved'
             and execution_id is null
             and objective_id = any($2::uuid[])
           returning id`,
          [workspaceId, affectedObjectiveIds]
        )
      ).rows.map((r) => String(r.id))
    : [];

  // 7. Record deduplicated monitoring condition for provider_revoked.
  await tx.query(
    `insert into monitoring_conditions (workspace_id, kind, subject, detail, basis)
     values ($1, 'provider_revoked', $2, $3, $4)
     on conflict (workspace_id, kind, subject) where resolved_at is null do update
       set last_observed_at = now(), detail = excluded.detail, basis = excluded.basis`,
    [
      workspaceId,
      providerId,
      JSON.stringify({ providerId, ensName, reason: revocationReason }),
      JSON.stringify({ requestedStatus, revokedAt: new Date().toISOString() }),
    ]
  );

  // 8. Append hash-chained audit record (without modifying historical signed evidence_records).
  const audit = await appendAuditInTx(tx, workspaceId, {
    recordType: "independent_verification",
    payload: {
      eventType: "provider_revoked",
      providerId,
      ensName,
      previousStatus: providerRow.authorization_status,
      nextStatus: nextDbStatus,
      requestedStatus,
      revocationReason,
      invalidatedStrategyIds,
      revokedAuthorizationIds: revokedAuthIds,
      blockedRunIds,
      cancelledX402PaymentIds: cancelledPayments,
      releasedAllocationIds: releasedAllocations,
      historicalEvidencePreserved: true,
    },
  });

  await tx.query(
    `insert into agent_events (workspace_id, stage, event_type, detail)
     values ($1, 'investigate', 'provider_revoked', $2)`,
    [
      workspaceId,
      JSON.stringify({
        providerId,
        ensName,
        revocationReason,
        invalidatedStrategyIds,
        blockedRunIds,
        releasedAllocationIds: releasedAllocations,
      }),
    ]
  );

  clearWorldModelCache(workspaceId);

  return {
    invalidatedStrategyIds,
    revokedAuthorizationIds: revokedAuthIds,
    blockedRunIds,
    cancelledX402PaymentIds: cancelledPayments,
    releasedAllocationIds: releasedAllocations,
    historicalEvidencePreserved: true,
    auditRecordId: audit.id,
  };
}

/** Updates provider authorization, price ceiling, or performs fail-closed revocation with downstream invalidation. */
export async function setProviderAuthorization(
  db: Database,
  userId: string,
  workspaceId: string,
  providerId: string,
  input: SetProviderAuthorizationInput
): Promise<{ provider: ProviderRecord; invalidation: RevocationInvalidationReport | null }> {
  const validProviderId = requireUuid(providerId, "provider");
  const validMaxPrice =
    input.maxPriceUsdc !== undefined
      ? parseExactBaseUnits(input.maxPriceUsdc, "maxPriceUsdc", true)
      : undefined;

  if (
    input.status === undefined &&
    validMaxPrice === undefined &&
    input.authorizationScope === undefined
  ) {
    throw new StoreError("invalid", "At least one authorization field or maxPriceUsdc is required.");
  }

  const isRevocationOnly =
    (input.status === "revoked" || input.status === "untrusted") &&
    validMaxPrice === undefined &&
    input.authorizationScope === undefined;

  const requiresApproverPreflight =
    input.status === "authorized" ||
    validMaxPrice !== undefined ||
    input.authorizationScope !== undefined;

  const requiredRoles = requiresApproverPreflight ? APPROVERS : GOVERNANCE_ROLES;

  const result = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, requiredRoles);

    const current = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and id = $2 for update",
        [workspaceId, validProviderId]
      )
    ).rows[0];
    if (!current) {
      throw new StoreError("not_found", "Evidence provider not found in this workspace.");
    }

    if (!isRevocationOnly && String(current.authorization_status) === "authorized") {
      await requireRole(tx, userId, workspaceId, APPROVERS);
    }

    const nextScope =
      input.authorizationScope !== undefined
        ? input.authorizationScope.trim()
        : String(current.authorization_scope);
    const nextPrice = validMaxPrice ?? String(current.max_price_usdc);

    if (input.status === "revoked" || input.status === "untrusted") {
      if (input.reason !== undefined && !input.reason.trim()) {
        throw new StoreError("invalid", "Revocation reason cannot be empty.");
      }
      const revocationReason =
        input.reason?.trim() ||
        (input.status === "untrusted"
          ? "Provider marked untrusted by workspace governance."
          : "Provider revoked by workspace governance.");

      const { rows } = await tx.query<Row>(
        `update evidence_providers
         set authorization_status = 'restricted',
             authorization_scope = $3,
             max_price_usdc = $4,
             revoked_at = coalesce(revoked_at, now()),
             revocation_reason = $5,
             updated_at = now()
         where workspace_id = $1 and id = $2
         returning *`,
        [workspaceId, validProviderId, nextScope, nextPrice, revocationReason]
      );

      const invalidation = await applyProviderRevocationInvalidation(
        tx,
        workspaceId,
        current,
        revocationReason,
        input.status,
        "restricted"
      );

      return { provider: toProviderRecord(rows[0]), invalidation };
    }

    if (input.status === "authorized") {
      if (current.ens_status !== "resolved" || !current.verified_at || !current.resolved_address) {
        throw new StoreError(
          "conflict",
          "Provider ENS identity must be resolved and verified before authorization."
        );
      }
      const ensMeta =
        current.ens_metadata && typeof current.ens_metadata === "object" && !Array.isArray(current.ens_metadata)
          ? (current.ens_metadata as Record<string, unknown>)
          : {};
      if (ensMeta.reverseMatch !== true) {
        throw new StoreError(
          "conflict",
          "Provider ENS identity must satisfy ENSIP-19 reverse primary name binding (reverseMatch === true) before authorization."
        );
      }
      await tx.query(
        `update monitoring_conditions
         set resolved_at = now(), last_observed_at = now()
         where workspace_id = $1 and kind = 'provider_revoked' and subject = $2 and resolved_at is null`,
        [workspaceId, validProviderId]
      );
    }

    const nextDbStatus =
      input.status === "authorized"
        ? "authorized"
        : input.status === "restricted"
          ? "restricted"
          : input.status === "pending"
            ? "pending"
            : String(current.authorization_status);

    const clearRevocation = input.status === "authorized";
    const { rows } = await tx.query<Row>(
      `update evidence_providers
       set authorization_status = $3,
           authorization_scope = $4,
           max_price_usdc = $5,
           revoked_at = case when $6 then null else revoked_at end,
           revocation_reason = case when $6 then null else revocation_reason end,
           updated_at = now()
       where workspace_id = $1 and id = $2
       returning *`,
      [workspaceId, validProviderId, nextDbStatus, nextScope, nextPrice, clearRevocation]
    );

    if (input.status === "authorized") {
      await appendAuditInTx(tx, workspaceId, {
        recordType: "independent_verification",
        payload: {
          eventType: "provider_authorized",
          providerId: validProviderId,
          ensName: current.ens_name,
          resolvedAddress: current.resolved_address,
          maxPriceUsdc: nextPrice,
        },
      });
    }

    return { provider: toProviderRecord(rows[0]), invalidation: null };
  });
  clearWorldModelCache(workspaceId);
  return result;
}

/** Fail-closed lookup of payment destination and SSRF-validated endpoint for authorized providers. */
export async function getAuthorizedProviderPaymentDestination(
  db: Database,
  userId: string,
  workspaceId: string,
  providerId: string
): Promise<{
  providerId: string;
  ensName: string;
  endpoint: string;
  payTo: `0x${string}`;
  maxPriceUsdc: string;
  paymentNetwork: string | null;
  ensStatus: string;
}> {
  const validProviderId = requireUuid(providerId, "provider");
  const row = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const found = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and id = $2",
        [workspaceId, validProviderId]
      )
    ).rows[0];
    if (!found) {
      throw new StoreError("not_found", "Evidence provider not found in this workspace.");
    }
    return found;
  });

  if (row.revoked_at !== null) {
    throw new StoreError("forbidden", "Evidence provider authorization has been revoked.");
  }
  if (row.authorization_status !== "authorized") {
    throw new StoreError("forbidden", "Evidence provider is not authorized.");
  }
  if (row.ens_status !== "resolved" || !row.verified_at) {
    throw new StoreError("forbidden", "Evidence provider ENS identity is not verified.");
  }

  const rawPayTo =
    (row.payment_destination as string | null) ?? (row.resolved_address as string | null);
  if (!rawPayTo || !isAddress(rawPayTo)) {
    throw new StoreError("invalid", "Authorized provider lacks a valid 0x payment destination.");
  }
  if (typeof row.endpoint !== "string" || !row.endpoint.trim()) {
    throw new StoreError("invalid", "Authorized provider lacks an HTTPS endpoint.");
  }

  const safeEndpoint = (await assertExternalHttpsUrl(row.endpoint)).toString();

  return {
    providerId: String(row.id),
    ensName: String(row.ens_name),
    endpoint: safeEndpoint,
    payTo: getAddress(rawPayTo),
    maxPriceUsdc: String(row.max_price_usdc),
    paymentNetwork: (row.payment_network as string | null) ?? null,
    ensStatus: String(row.ens_status),
  };
}

/** Deterministic EIP-191 personal_sign message binding envelope metadata and canonical payload hash. */
export function buildEvidenceSigningMessage(input: {
  schemaVersion: string;
  providerEns: string;
  evidenceType: string;
  contentHash: string;
  issuedAt: string;
  expiresAt: string;
  provenance: string;
}): string {
  return canonicalJson({
    domain: "axiom.evidence.v1",
    schemaVersion: input.schemaVersion.trim(),
    providerEns: input.providerEns.trim().toLowerCase(),
    evidenceType: input.evidenceType.trim(),
    contentHash: input.contentHash.trim().toLowerCase(),
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    provenance: input.provenance.trim(),
  });
}

/** Verifies canonical SHA-256 content hash, expiry, and EIP-191 provider signature fail-closed. */
export async function verifySignedEvidence(
  envelope: SignedEvidenceEnvelope,
  expectedSigner: string
): Promise<{ valid: boolean; reason: string; contentHash: string }> {
  if (!expectedSigner || !isAddress(expectedSigner)) {
    return { valid: false, reason: "Expected signer address is invalid.", contentHash: "" };
  }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return { valid: false, reason: "Signed evidence envelope must be a JSON object.", contentHash: "" };
  }
  if (!envelope.payload || typeof envelope.payload !== "object" || Array.isArray(envelope.payload)) {
    return { valid: false, reason: "Evidence envelope payload must be a JSON object.", contentHash: "" };
  }

  const requiredStrings: [string, unknown][] = [
    ["evidenceType", envelope.evidenceType],
    ["providerEns", envelope.providerEns],
    ["schemaVersion", envelope.schemaVersion],
    ["provenance", envelope.provenance],
    ["issuedAt", envelope.issuedAt],
    ["expiresAt", envelope.expiresAt],
    ["contentHash", envelope.contentHash],
    ["signerAddress", envelope.signerAddress],
    ["signature", envelope.signature],
  ];
  for (const [label, value] of requiredStrings) {
    if (typeof value !== "string" || !value.trim()) {
      return { valid: false, reason: `Missing or invalid envelope field: ${label}.`, contentHash: "" };
    }
  }

  const contentHash = sha256Hex(canonicalJson(envelope.payload));
  if (!HEX64_RE.test(envelope.contentHash.trim()) || envelope.contentHash.trim().toLowerCase() !== contentHash) {
    return {
      valid: false,
      reason: "Content hash mismatch against canonical payload.",
      contentHash,
    };
  }

  if (!isAddress(envelope.signerAddress)) {
    return { valid: false, reason: "Envelope signerAddress is not a valid EVM address.", contentHash };
  }
  if (envelope.signerAddress.toLowerCase() !== expectedSigner.toLowerCase()) {
    return {
      valid: false,
      reason: "Envelope signerAddress does not match expected provider address.",
      contentHash,
    };
  }

  const issuedMs = Date.parse(envelope.issuedAt);
  const expiresMs = Date.parse(envelope.expiresAt);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs)) {
    return { valid: false, reason: "Envelope issuedAt or expiresAt is not a valid ISO timestamp.", contentHash };
  }
  if (expiresMs <= issuedMs) {
    return { valid: false, reason: "Envelope expiresAt must be later than issuedAt.", contentHash };
  }
  if (expiresMs <= Date.now()) {
    return { valid: false, reason: "Signed evidence envelope has expired.", contentHash };
  }

  if (!SIG_HEX_RE.test(envelope.signature) || envelope.signature.length % 2 !== 0) {
    return { valid: false, reason: "Malformed EIP-191 signature hex string.", contentHash };
  }

  const message = buildEvidenceSigningMessage({
    schemaVersion: envelope.schemaVersion,
    providerEns: envelope.providerEns,
    evidenceType: envelope.evidenceType,
    contentHash,
    issuedAt: envelope.issuedAt,
    expiresAt: envelope.expiresAt,
    provenance: envelope.provenance,
  });

  try {
    const recovered = await recoverMessageAddress({
      message,
      signature: envelope.signature,
    });
    if (recovered.toLowerCase() !== expectedSigner.toLowerCase()) {
      return {
        valid: false,
        reason: "Recovered EIP-191 signer does not match expected provider signer.",
        contentHash,
      };
    }
    const verified = await verifyMessage({
      address: getAddress(expectedSigner),
      message,
      signature: envelope.signature,
    });
    if (!verified) {
      return {
        valid: false,
        reason: "EIP-191 signature verification returned false.",
        contentHash,
      };
    }
  } catch {
    return {
      valid: false,
      reason: "EIP-191 signature verification failed.",
      contentHash,
    };
  }

  return {
    valid: true,
    reason: "Verified EIP-191 provider signature and canonical SHA-256 content hash.",
    contentHash,
  };
}

/** Verifies a signed evidence envelope against a stored workspace provider without persisting it. */
export async function verifyProviderEvidencePreview(
  db: Database,
  userId: string,
  workspaceId: string,
  providerId: string,
  envelope: SignedEvidenceEnvelope
): Promise<{ valid: boolean; reason: string; contentHash: string; providerEns: string }> {
  const validProviderId = requireUuid(providerId, "provider");
  const provider = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const row = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and id = $2",
        [workspaceId, validProviderId]
      )
    ).rows[0];
    if (!row) throw new StoreError("not_found", "Evidence provider not found in this workspace.");
    return toProviderRecord(row);
  });

  if (provider.revokedAt !== null) {
    return {
      valid: false,
      reason: "Evidence provider has been revoked.",
      contentHash: "",
      providerEns: provider.ensName,
    };
  }
  if (provider.ensStatus !== "resolved" || !provider.resolvedAddress) {
    return {
      valid: false,
      reason: "Evidence provider does not have a resolved ENS signer address.",
      contentHash: "",
      providerEns: provider.ensName,
    };
  }

  try {
    const { normalized } = normalizeAndValidateEnsName(envelope?.providerEns ?? "");
    if (normalized !== provider.ensName) {
      return {
        valid: false,
        reason: `Envelope providerEns (${normalized}) does not match provider (${provider.ensName}).`,
        contentHash: "",
        providerEns: provider.ensName,
      };
    }
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : "Invalid envelope providerEns.",
      contentHash: "",
      providerEns: provider.ensName,
    };
  }

  const result = await verifySignedEvidence(envelope, provider.resolvedAddress);
  return { ...result, providerEns: provider.ensName };
}

/** Persists a cryptographically verified signed evidence envelope for an authorized provider. */
export async function recordVerifiedProviderEvidence(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    providerId: string;
    objectiveId?: string;
    costUsdc?: BaseUnits;
    paymentRef?: string;
    envelope: SignedEvidenceEnvelope;
  }
): Promise<SignedEvidenceRecord> {
  const validProviderId = requireUuid(input.providerId, "provider");
  const validObjectiveId = input.objectiveId
    ? requireUuid(input.objectiveId, "objective")
    : null;
  const costUsdc =
    input.costUsdc !== undefined ? parseExactBaseUnits(input.costUsdc, "costUsdc", true) : "0";

  const saved = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);

    const providerRow = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and id = $2 for share",
        [workspaceId, validProviderId]
      )
    ).rows[0];
    if (!providerRow) {
      throw new StoreError("not_found", "Evidence provider not found in this workspace.");
    }
    const provider = toProviderRecord(providerRow);

    if (provider.revokedAt !== null) {
      throw new StoreError("forbidden", "Cannot record evidence from a revoked provider.");
    }
    if (provider.authorizationStatus !== "authorized") {
      throw new StoreError("forbidden", "Provider must be authorized before persisting evidence.");
    }
    if (provider.ensStatus !== "resolved" || !provider.verifiedAt || !provider.resolvedAddress) {
      throw new StoreError("forbidden", "Provider ENS identity must be resolved and verified.");
    }

    const { normalized: envelopeEns } = normalizeAndValidateEnsName(input.envelope?.providerEns ?? "");
    if (envelopeEns !== provider.ensName) {
      throw new StoreError(
        "invalid",
        `Envelope providerEns (${envelopeEns}) does not match provider (${provider.ensName}).`
      );
    }

    const verification = await verifySignedEvidence(input.envelope, provider.resolvedAddress);
    if (!verification.valid) {
      throw new StoreError("invalid", verification.reason);
    }

    const { rows } = await tx.query<Row>(
      `insert into evidence_records (
         workspace_id, provider_id, objective_id, evidence_type, provenance,
         content_hash, cost_usdc, payment_ref, acquired_at, expires_at,
         verification_status, payload, provider_signature, signer_address, schema_version
       )
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'valid', $11, $12, $13, $14)
       returning *`,
      [
        workspaceId,
        validProviderId,
        validObjectiveId,
        input.envelope.evidenceType.trim(),
        input.envelope.provenance.trim(),
        verification.contentHash,
        costUsdc,
        input.paymentRef?.trim() || null,
        input.envelope.issuedAt,
        input.envelope.expiresAt,
        JSON.stringify(input.envelope.payload),
        input.envelope.signature,
        input.envelope.signerAddress.toLowerCase(),
        input.envelope.schemaVersion.trim(),
      ]
    );

    const record = toSignedEvidenceRecord(rows[0]);
    record.ensSnapshot = provider.ensMetadata;

    await appendAuditInTx(tx, workspaceId, {
      recordType: "evidence_acquisition",
      objectiveId: validObjectiveId,
      payload: {
        evidenceId: record.id,
        providerId: provider.id,
        ensName: provider.ensName,
        contentHash: verification.contentHash,
        signerAddress: input.envelope.signerAddress.toLowerCase(),
        ensSnapshot: provider.ensMetadata,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'investigate', 'evidence_verified', 'evidence', $3, $4)`,
      [
        workspaceId,
        validObjectiveId,
        record.id,
        JSON.stringify({
          providerId: provider.id,
          ensName: provider.ensName,
          contentHash: verification.contentHash,
          evidenceType: record.evidenceType,
        }),
      ]
    );

    return record;
  });
  clearWorldModelCache(workspaceId);
  return saved;
}

export const ensTrustService: EnsTrustServiceContract = {
  resolveProviderEns,
  getAuthorizedProviderPaymentDestination,
  verifySignedEvidence,
};
