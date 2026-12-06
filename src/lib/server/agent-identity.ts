import "server-only";
import { PublicKey } from "@hiero-ledger/sdk";
import { createPublicClient, http, isAddress, parseAbi } from "viem";
import { ERC8004_REGISTRIES, isValidHederaAccountId } from "@/lib/networks";
import { readServerConfig } from "@/lib/server/config";
import {
  assertExternalHttpsUrl,
  parseExactBaseUnits,
  sha256Hex,
  type HcsAuditServiceContract,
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
import type {
  AgentCapabilityClaim,
  AgentIdentityRecord,
  FinancialEnvironment,
  FinancialPolicyRecord,
  HcsAnchorReceipt,
  NetworkId,
  WalletRecord,
} from "@/types/finance";

type Row = Record<string, unknown>;

export const AGENT_IDENTITY_AUTHORITY_BOUNDARY = {
  canSignTreasuryFunds: false,
  canBypassPolicy: false,
  canBypassHumanApproval: false,
  spendingAuthorityModel: "explicit_workspace_policy_and_approval",
  identityProves: "capability_and_provenance_only",
} as const;

export const ERC8004_DEFAULT_RPCS: Record<"mainnet" | "sepolia", string> = {
  mainnet: "https://ethereum-rpc.publicnode.com",
  sepolia: "https://ethereum-sepolia-rpc.publicnode.com",
};

export const ERC8004_STANDARD_NOTICE =
  "EIP-8004 is a Draft standard; reference vanity registries are deployed live on Ethereum Mainnet and Sepolia for read-only provenance inspection.";

const ERC8004_INSPECTION_ABI = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function getVersion() view returns (string)",
  "function getIdentityRegistry() view returns (address)",
]);

const DER_PRIVATE_PREFIXES = /^(?:0x)?(?:302e0201|30300201|30540201|30740201|3081[0-9a-f]{2}0201)/i;
const SECRET_PREFIXES = /^(?:sk_|priv_|private[_:-]|secret[_:-]|xprv|tprv|nsec1|mnemonic:|seed:)/i;
const MNEMONIC_RE = /^[a-z]+(?:\s+[a-z]+){11,23}$/i;
const EVM_RAW_PRIVKEY_RE = /^0x[0-9a-f]{64}$/i;
const SECP256K1_PUBKEY_RE = /^(?:0x)?(?:(?:02|03)[0-9a-f]{64}|04[0-9a-f]{128})$/i;
const EXPLICIT_COMMITMENT_RE = /^(?:sha256:[0-9a-f]{64}|ed25519:[0-9a-f]{64}|secp256k1:(?:02|03)[0-9a-f]{64}|pubkey:[0-9a-f]{64,130})$/i;
const BARE_64_HEX_RE = /^[0-9a-f]{64}$/i;

export interface ValidatedPublicKeyCommitment {
  commitment: string;
  keyKind: "evm_address" | "secp256k1_pubkey" | "hedera_der_pubkey" | "ed25519_pubkey" | "sha256_fingerprint";
  fingerprint: string;
}

/**
 * Validates that a supplied agent key commitment is strictly a public key, address, or digest fingerprint.
 * Private keys (EVM 32-byte 0x hex, Hedera DER private keys, PEM blocks, xprv/sk_ tokens, mnemonics) are rejected fail-closed.
 */
export function validatePublicKeyCommitment(raw: unknown): ValidatedPublicKeyCommitment {
  if (typeof raw !== "string") {
    throw new StoreError("invalid", "publicKeyCommitment must be a non-empty string.");
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || /[\r\n\0]/.test(trimmed)) {
    throw new StoreError("invalid", "publicKeyCommitment must be a single-line non-empty public key, address, or fingerprint.");
  }

  if (
    /private\s*key/i.test(trimmed) ||
    /-----begin/i.test(trimmed) ||
    SECRET_PREFIXES.test(trimmed) ||
    MNEMONIC_RE.test(trimmed) ||
    /["']?(?:privateKey|secretKey|mnemonic|seed)["']?\s*:/i.test(trimmed) ||
    DER_PRIVATE_PREFIXES.test(trimmed)
  ) {
    throw new StoreError("invalid", "Private keys, seed phrases, and raw secrets are strictly forbidden as publicKeyCommitment.");
  }

  if (EVM_RAW_PRIVKEY_RE.test(trimmed)) {
    throw new StoreError(
      "invalid",
      "32-byte 0x-prefixed hex values match EVM private keys and are forbidden; provide a public address, public key, or sha256:<hex> commitment."
    );
  }

  if (isAddress(trimmed)) {
    const normalized = trimmed.toLowerCase();
    return {
      commitment: normalized,
      keyKind: "evm_address",
      fingerprint: sha256Hex(normalized),
    };
  }

  if (EXPLICIT_COMMITMENT_RE.test(trimmed)) {
    const normalized = trimmed.toLowerCase();
    return {
      commitment: normalized,
      keyKind: normalized.startsWith("sha256:")
        ? "sha256_fingerprint"
        : normalized.startsWith("secp256k1:")
          ? "secp256k1_pubkey"
          : "ed25519_pubkey",
      fingerprint: sha256Hex(normalized),
    };
  }

  if (SECP256K1_PUBKEY_RE.test(trimmed)) {
    const normalized = trimmed.toLowerCase();
    return {
      commitment: normalized,
      keyKind: "secp256k1_pubkey",
      fingerprint: sha256Hex(normalized),
    };
  }

  // Validate Hedera DER public keys (or bare 64-hex raw Ed25519 public key / SHA-256 commitment).
  if (BARE_64_HEX_RE.test(trimmed) || /^(?:302a3005|302d3007|30563010)/i.test(trimmed)) {
    try {
      PublicKey.fromString(trimmed);
      const normalized = trimmed.toLowerCase();
      return {
        commitment: normalized,
        keyKind: BARE_64_HEX_RE.test(normalized) ? "ed25519_pubkey" : "hedera_der_pubkey",
        fingerprint: sha256Hex(normalized),
      };
    } catch {
      if (BARE_64_HEX_RE.test(trimmed)) {
        const normalized = trimmed.toLowerCase();
        return {
          commitment: normalized,
          keyKind: "sha256_fingerprint",
          fingerprint: sha256Hex(normalized),
        };
      }
    }
  }

  throw new StoreError(
    "invalid",
    "publicKeyCommitment must be a valid EVM address, secp256k1/Ed25519/Hedera DER public key, or sha256:<hex> fingerprint."
  );
}

const CHAIN_ALIASES: Record<string, string> = {
  mainnet: "1",
  ethereum: "1",
  "ethereum-mainnet": "1",
  sepolia: "11155111",
  "ethereum-sepolia": "11155111",
  "unichain-mainnet": "130",
  "unichain-sepolia": "1301",
  "hedera-mainnet": "295",
  "hedera-testnet": "296",
};

function normalizeHcs14Network(namespace: "hedera" | "eip155", rawNetwork: string): string {
  const net = rawNetwork.trim().toLowerCase();
  if (namespace === "hedera") {
    if (net === "testnet" || net === "hedera-testnet") return "testnet";
    if (net === "mainnet" || net === "hedera-mainnet") return "mainnet";
    if (net === "previewnet" || net === "hedera-previewnet") return "previewnet";
    throw new StoreError("invalid", "Unsupported Hedera network for HCS-14 UAID.");
  }

  if (net in CHAIN_ALIASES) return CHAIN_ALIASES[net];
  const prefixed = net.match(/^eip155:(\d+)$/);
  if (prefixed && BigInt(prefixed[1]) > BigInt(0)) return prefixed[1];
  if (/^\d+$/.test(net) && BigInt(net) > BigInt(0)) return net;
  throw new StoreError("invalid", "Unsupported EIP-155 chain identifier for HCS-14 UAID.");
}

export interface BuildHcs14UaidInput {
  namespace: "hedera" | "eip155";
  network: string;
  subjectId: string;
  manifestDigest: string;
}

export interface Hcs14UaidDescriptor {
  uaid: string;
  did: string;
  namespace: "hedera" | "eip155";
  network: string;
  subjectId: string;
  manifestDigest: string;
  shortHash: string;
  standard: "hcs-14-uaid";
}

/**
 * Generates a deterministic HCS-14 compliant UAID and corresponding DID string bound to a canonical capability manifest digest.
 */
export function buildHcs14Uaid(input: BuildHcs14UaidInput): Hcs14UaidDescriptor {
  if (input.namespace !== "hedera" && input.namespace !== "eip155") {
    throw new StoreError("invalid", "HCS-14 namespace must be 'hedera' or 'eip155'.");
  }

  const digest = input.manifestDigest.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    throw new StoreError("invalid", "manifestDigest must be a 64-character SHA-256 hex digest.");
  }
  const shortHash = digest.slice(0, 16);
  const network = normalizeHcs14Network(input.namespace, input.network);

  const rawSubject = input.subjectId.trim();
  if (!rawSubject || /[;\s:#/?]/.test(rawSubject)) {
    throw new StoreError("invalid", "subjectId must be a valid non-empty account or public identifier without delimiters.");
  }

  let subjectId = rawSubject;
  if (input.namespace === "hedera") {
    if (!isValidHederaAccountId(rawSubject) && !/^[a-zA-Z0-9._-]{3,128}$/.test(rawSubject)) {
      throw new StoreError("invalid", "Hedera HCS-14 subjectId must be a valid account ID or identifier.");
    }
    const did = `did:hedera:${network}:${subjectId}`;
    return {
      uaid: `uaid:${did};hash=${shortHash}`,
      did,
      namespace: "hedera",
      network,
      subjectId,
      manifestDigest: digest,
      shortHash,
      standard: "hcs-14-uaid",
    };
  }

  if (isAddress(rawSubject)) {
    subjectId = rawSubject.toLowerCase();
  } else if (/^[a-zA-Z0-9._-]{3,128}$/.test(rawSubject)) {
    subjectId = rawSubject.toLowerCase();
  } else {
    throw new StoreError("invalid", "EIP-155 HCS-14 subjectId must be a valid EVM address or identifier.");
  }

  const did = `did:pkh:eip155:${network}:${subjectId}`;
  return {
    uaid: `uaid:did:eip155:${network}:${subjectId};hash=${shortHash}`,
    did,
    namespace: "eip155",
    network,
    subjectId,
    manifestDigest: digest,
    shortHash,
    standard: "hcs-14-uaid",
  };
}

export interface BuildCapabilityManifestInput {
  workspaceId: string;
  environment: FinancialEnvironment;
  claims: AgentCapabilityClaim[];
  controllerAccount?: string;
  publicKeyCommitment?: string;
  profileLabel?: string;
  rotatedFromId?: string | null;
}

export interface CanonicalCapabilityManifest {
  schemaVersion: "axiom.hcs14.capability-manifest.v1";
  workspaceId: string;
  environment: FinancialEnvironment;
  authorityBoundary: typeof AGENT_IDENTITY_AUTHORITY_BOUNDARY;
  claims: AgentCapabilityClaim[];
  standards: {
    hcs14: "uaid_did_capability_binding";
    erc8004: "draft_erc8004_registry_reference_optional";
  };
  controllerAccount?: string;
  publicKeyCommitment?: string;
  profileLabel?: string;
  rotatedFromId?: string | null;
}

export interface CanonicalCapabilityManifestResult {
  manifest: CanonicalCapabilityManifest;
  canonicalPayload: string;
  manifestDigest: string;
  authorityBoundary: typeof AGENT_IDENTITY_AUTHORITY_BOUNDARY;
}

/**
 * Canonicalizes capability claims with an explicit non-custodial authority boundary and computes a deterministic SHA-256 digest.
 */
export function buildCanonicalCapabilityManifest(
  input: BuildCapabilityManifestInput
): CanonicalCapabilityManifestResult {
  const workspaceId = requireUuid(input.workspaceId, "workspace");
  if (!["demo", "testnet", "mainnet"].includes(input.environment)) {
    throw new StoreError("invalid", "Environment must be demo, testnet, or mainnet.");
  }
  if (!Array.isArray(input.claims)) {
    throw new StoreError("invalid", "Capability claims must be an array.");
  }

  const canonicalClaims: AgentCapabilityClaim[] = input.claims
    .map((claim) => ({
      capabilityId: String(claim.capabilityId ?? "").trim(),
      status: claim.status,
      networks: [...(claim.networks ?? [])].sort(),
      mutation: Boolean(claim.mutation),
      requiresAuthorization: Boolean(claim.requiresAuthorization),
      detail: String(claim.detail ?? "").trim(),
    }))
    .filter((claim) => claim.capabilityId.length > 0)
    .sort((a, b) => (a.capabilityId < b.capabilityId ? -1 : a.capabilityId > b.capabilityId ? 1 : 0));

  const commitment = input.publicKeyCommitment !== undefined
    ? validatePublicKeyCommitment(input.publicKeyCommitment).commitment
    : undefined;

  const manifest: CanonicalCapabilityManifest = {
    schemaVersion: "axiom.hcs14.capability-manifest.v1",
    workspaceId,
    environment: input.environment,
    authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
    claims: canonicalClaims,
    standards: {
      hcs14: "uaid_did_capability_binding",
      erc8004: "draft_erc8004_registry_reference_optional",
    },
    ...(input.controllerAccount !== undefined ? { controllerAccount: input.controllerAccount.trim() } : {}),
    ...(commitment !== undefined ? { publicKeyCommitment: commitment } : {}),
    ...(input.profileLabel !== undefined ? { profileLabel: input.profileLabel.trim() } : {}),
    ...(input.rotatedFromId !== undefined ? { rotatedFromId: input.rotatedFromId } : {}),
  };

  const canonicalPayload = canonicalJson(manifest);
  const manifestDigest = sha256Hex(canonicalPayload);

  return {
    manifest,
    canonicalPayload,
    manifestDigest,
    authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
  };
}

export interface Erc8004RegistryInspection {
  erc8004Status: "draft_erc8004_live_registry";
  standardNotice: string;
  network: "mainnet" | "sepolia";
  chainId: number;
  rpcUrl: string;
  identityRegistry: {
    address: `0x${string}`;
    deployed: boolean;
    bytecodePresent: boolean;
    name: string | null;
    symbol: string | null;
    version: string | null;
  };
  reputationRegistry: {
    address: `0x${string}`;
    deployed: boolean;
    bytecodePresent: boolean;
    version: string | null;
    linkedIdentityRegistry: `0x${string}` | null;
  };
  validationRegistry: {
    address: `0x${string}` | null;
    deployed: boolean;
    bytecodePresent: boolean;
    version: string | null;
    linkedIdentityRegistry: `0x${string}` | null;
  };
  tokenInspection: {
    tokenId: string;
    exists: boolean;
    owner: `0x${string}` | null;
    tokenUri: string | null;
    error: string | null;
  } | null;
  inspectedAt: string;
  reachable: boolean;
  error: string | null;
}

/**
 * Performs live read-only inspection of the Draft EIP-8004 vanity registries on Ethereum Mainnet or Sepolia.
 */
export async function inspectErc8004Registries(input: {
  network: "mainnet" | "sepolia";
  agentTokenId?: string | number;
  rpcUrl?: string;
}): Promise<Erc8004RegistryInspection> {
  if (input.network !== "mainnet" && input.network !== "sepolia") {
    throw new StoreError("invalid", "ERC-8004 inspection network must be 'mainnet' or 'sepolia'.");
  }

  const rawRpcUrl = input.rpcUrl !== undefined ? input.rpcUrl : ERC8004_DEFAULT_RPCS[input.network];
  const validatedRpc = await assertExternalHttpsUrl(rawRpcUrl);
  const rpcUrl = validatedRpc.toString();

  let tokenIdStr: string | null = null;
  if (input.agentTokenId !== undefined && input.agentTokenId !== null && String(input.agentTokenId).trim() !== "") {
    tokenIdStr = parseExactBaseUnits(input.agentTokenId, "agentTokenId", true);
  }

  const reg = ERC8004_REGISTRIES[input.network];
  const inspectedAt = new Date().toISOString();

  const client = createPublicClient({
    transport: http(rpcUrl, {
      timeout: 5_000,
      retryCount: 0,
      fetchOptions: { redirect: "manual" },
      onFetchResponse: async (res) => {
        if (res.status >= 300 && res.status < 400) {
          await res.body?.cancel().catch(() => {});
          throw new StoreError(
            "forbidden",
            "HTTP redirects from external ERC-8004 RPC endpoints are blocked by SSRF policy."
          );
        }
      },
    }),
  });

  try {
    const [idCode, repCode, valCode] = await Promise.all([
      client.getCode({ address: reg.identityRegistry }),
      client.getCode({ address: reg.reputationRegistry }),
      reg.validationRegistry ? client.getCode({ address: reg.validationRegistry }) : Promise.resolve(undefined),
    ]);

    const idPresent = Boolean(idCode && idCode !== "0x" && idCode.length > 2);
    const repPresent = Boolean(repCode && repCode !== "0x" && repCode.length > 2);
    const valPresent = Boolean(valCode && valCode !== "0x" && valCode.length > 2);

    const [idName, idSymbol, idVersion, repVersion, repIdentity, valVersion, valIdentity] = await Promise.all([
      idPresent
        ? client
            .readContract({ address: reg.identityRegistry, abi: ERC8004_INSPECTION_ABI, functionName: "name" })
            .catch(() => null)
        : Promise.resolve(null),
      idPresent
        ? client
            .readContract({ address: reg.identityRegistry, abi: ERC8004_INSPECTION_ABI, functionName: "symbol" })
            .catch(() => null)
        : Promise.resolve(null),
      idPresent
        ? client
            .readContract({ address: reg.identityRegistry, abi: ERC8004_INSPECTION_ABI, functionName: "getVersion" })
            .catch(() => null)
        : Promise.resolve(null),
      repPresent
        ? client
            .readContract({ address: reg.reputationRegistry, abi: ERC8004_INSPECTION_ABI, functionName: "getVersion" })
            .catch(() => null)
        : Promise.resolve(null),
      repPresent
        ? client
            .readContract({
              address: reg.reputationRegistry,
              abi: ERC8004_INSPECTION_ABI,
              functionName: "getIdentityRegistry",
            })
            .catch(() => null)
        : Promise.resolve(null),
      reg.validationRegistry && valPresent
        ? client
            .readContract({ address: reg.validationRegistry, abi: ERC8004_INSPECTION_ABI, functionName: "getVersion" })
            .catch(() => null)
        : Promise.resolve(null),
      reg.validationRegistry && valPresent
        ? client
            .readContract({
              address: reg.validationRegistry,
              abi: ERC8004_INSPECTION_ABI,
              functionName: "getIdentityRegistry",
            })
            .catch(() => null)
        : Promise.resolve(null),
    ]);

    let tokenInspection: Erc8004RegistryInspection["tokenInspection"] = null;
    if (tokenIdStr !== null) {
      if (!idPresent) {
        tokenInspection = {
          tokenId: tokenIdStr,
          exists: false,
          owner: null,
          tokenUri: null,
          error: "IdentityRegistry contract bytecode is not present on this network.",
        };
      } else {
        const tokenIdBigInt = BigInt(tokenIdStr);
        try {
          const owner = await client.readContract({
            address: reg.identityRegistry,
            abi: ERC8004_INSPECTION_ABI,
            functionName: "ownerOf",
            args: [tokenIdBigInt],
          });
          const tokenUri = await client
            .readContract({
              address: reg.identityRegistry,
              abi: ERC8004_INSPECTION_ABI,
              functionName: "tokenURI",
              args: [tokenIdBigInt],
            })
            .catch(() => null);
          tokenInspection = {
            tokenId: tokenIdStr,
            exists: true,
            owner,
            tokenUri,
            error: null,
          };
        } catch {
          tokenInspection = {
            tokenId: tokenIdStr,
            exists: false,
            owner: null,
            tokenUri: null,
            error: "Token ID does not exist or reverted on IdentityRegistry.",
          };
        }
      }
    }

    return {
      erc8004Status: "draft_erc8004_live_registry",
      standardNotice: ERC8004_STANDARD_NOTICE,
      network: input.network,
      chainId: reg.chainId,
      rpcUrl,
      identityRegistry: {
        address: reg.identityRegistry,
        deployed: idPresent,
        bytecodePresent: idPresent,
        name: idName,
        symbol: idSymbol,
        version: idVersion,
      },
      reputationRegistry: {
        address: reg.reputationRegistry,
        deployed: repPresent,
        bytecodePresent: repPresent,
        version: repVersion,
        linkedIdentityRegistry: repIdentity,
      },
      validationRegistry: {
        address: reg.validationRegistry,
        deployed: valPresent,
        bytecodePresent: valPresent,
        version: valVersion,
        linkedIdentityRegistry: valIdentity,
      },
      tokenInspection,
      inspectedAt,
      reachable: true,
      error: null,
    };
  } catch (err) {
    let cur: unknown = err;
    for (let i = 0; i < 6 && cur && typeof cur === "object"; i++) {
      if (cur instanceof StoreError && (cur.code === "forbidden" || cur.code === "invalid")) {
        throw cur;
      }
      cur = (cur as { cause?: unknown }).cause;
    }
    return {
      erc8004Status: "draft_erc8004_live_registry",
      standardNotice: ERC8004_STANDARD_NOTICE,
      network: input.network,
      chainId: reg.chainId,
      rpcUrl,
      identityRegistry: {
        address: reg.identityRegistry,
        deployed: false,
        bytecodePresent: false,
        name: null,
        symbol: null,
        version: null,
      },
      reputationRegistry: {
        address: reg.reputationRegistry,
        deployed: false,
        bytecodePresent: false,
        version: null,
        linkedIdentityRegistry: null,
      },
      validationRegistry: {
        address: reg.validationRegistry,
        deployed: false,
        bytecodePresent: false,
        version: null,
        linkedIdentityRegistry: null,
      },
      tokenInspection: tokenIdStr
        ? {
            tokenId: tokenIdStr,
            exists: false,
            owner: null,
            tokenUri: null,
            error: "ERC-8004 RPC endpoint was unreachable.",
          }
        : null,
      inspectedAt,
      reachable: false,
      error: "ERC-8004 RPC endpoint is currently unreachable.",
    };
  }
}

interface WorkspaceCapabilityContext {
  workspaceId: string;
  environment: FinancialEnvironment;
  settlementNetwork: NetworkId;
  settlementAccountId: string | null;
  policy: FinancialPolicyRecord | null;
  wallets: WalletRecord[];
  activeHcsTopics: { topicId: string; network: NetworkId }[];
  verifiedProvidersCount: number;
}

async function loadWorkspaceCapabilityContext(tx: Tx, workspaceId: string): Promise<WorkspaceCapabilityContext> {
  const wsRes = await tx.query<Row>(
    "select id, environment, settlement_network, settlement_account_id from workspaces where id = $1",
    [workspaceId]
  );
  const policyRes = await tx.query<Row>(
    "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
    [workspaceId]
  );
  const walletRes = await tx.query<Row>(
    "select * from wallets where workspace_id = $1 and disabled_at is null order by created_at",
    [workspaceId]
  );
  const topicRes = await tx.query<Row>(
    "select topic_id, network from hcs_topics where workspace_id = $1 and active = true order by created_at",
    [workspaceId]
  );
  const providerRes = await tx.query<{ c: number }>(
    `select count(*)::int as c from evidence_providers
     where workspace_id = $1 and revoked_at is null and authorization_status = 'authorized' and ens_status = 'resolved'`,
    [workspaceId]
  );

  const ws = wsRes.rows[0];
  if (!ws) throw new StoreError("not_found", "Workspace not found.");

  return {
    workspaceId,
    environment: ws.environment as FinancialEnvironment,
    settlementNetwork: ws.settlement_network as NetworkId,
    settlementAccountId: (ws.settlement_account_id as string | null) ?? null,
    policy: policyRes.rows[0] ? toRecord<FinancialPolicyRecord>(policyRes.rows[0]) : null,
    wallets: walletRes.rows.map((r) => toRecord<WalletRecord>(r)),
    activeHcsTopics: topicRes.rows.map((r) => ({
      topicId: String(r.topic_id),
      network: r.network as NetworkId,
    })),
    verifiedProvidersCount: Number(providerRes.rows[0]?.c ?? 0),
  };
}

async function computeWorkspaceCapabilityClaims(
  ctx: WorkspaceCapabilityContext,
  hcsService?: HcsAuditServiceContract
): Promise<AgentCapabilityClaim[]> {
  const cfg = readServerConfig();
  const env = ctx.environment;
  const hederaNetId: NetworkId = env === "mainnet" ? "hedera-mainnet" : "hedera-testnet";
  const unichainNetId: NetworkId = env === "mainnet" ? "unichain-mainnet" : "unichain-sepolia";
  const allowedNetworks = ctx.policy?.allowedNetworks ?? [];
  const allowedOps = ctx.policy?.allowedOperations ?? [];

  const hasVerifiedHederaWallet = ctx.wallets.some(
    (w) => w.network === hederaNetId && Boolean(w.ownershipVerifiedAt)
  );
  const hasTestnetAgentKey =
    env === "testnet" &&
    cfg.hedera.network === "testnet" &&
    cfg.hedera.agentExecution &&
    Boolean(cfg.hedera.operatorId) &&
    Boolean(cfg.hedera.operatorKey);

  let hederaClaim: AgentCapabilityClaim;
  if (env === "demo") {
    hederaClaim = {
      capabilityId: "hedera",
      status: "unavailable",
      networks: [hederaNetId],
      mutation: false,
      requiresAuthorization: true,
      detail: "Demo workspace uses simulated accounts; live Hedera execution is disabled.",
    };
  } else if (!allowedNetworks.includes("hedera")) {
    hederaClaim = {
      capabilityId: "hedera",
      status: "unauthorized",
      networks: [hederaNetId],
      mutation: env === "testnet",
      requiresAuthorization: true,
      detail: "Workspace policy does not permit Hedera execution.",
    };
  } else if (hasTestnetAgentKey) {
    hederaClaim = {
      capabilityId: "hedera",
      status: "configured",
      networks: [hederaNetId],
      mutation: true,
      requiresAuthorization: true,
      detail: `Hedera testnet agent ${cfg.hedera.operatorId} configured; mutations still require policy and human authorization.`,
    };
  } else if (hasVerifiedHederaWallet) {
    hederaClaim = {
      capabilityId: "hedera",
      status: "available",
      networks: [hederaNetId],
      mutation: env === "testnet",
      requiresAuthorization: true,
      detail: `Verified Hedera wallet present on ${hederaNetId} (wallet signing only).`,
    };
  } else {
    hederaClaim = {
      capabilityId: "hedera",
      status: "unverified",
      networks: [hederaNetId],
      mutation: false,
      requiresAuthorization: true,
      detail: `No verified ${hederaNetId} wallet or enabled agent signer configured.`,
    };
  }

  let unichainClaim: AgentCapabilityClaim;
  if (env === "demo") {
    unichainClaim = {
      capabilityId: "unichain",
      status: "unavailable",
      networks: [unichainNetId],
      mutation: false,
      requiresAuthorization: true,
      detail: "Demo workspace skips live Unichain/Uniswap routing.",
    };
  } else if (!allowedNetworks.includes("unichain")) {
    unichainClaim = {
      capabilityId: "unichain",
      status: "unauthorized",
      networks: [unichainNetId],
      mutation: true,
      requiresAuthorization: true,
      detail: "Workspace policy does not authorize Unichain in allowedNetworks.",
    };
  } else if (!cfg.unichain.rpcUrl) {
    unichainClaim = {
      capabilityId: "unichain",
      status: "unavailable",
      networks: [unichainNetId],
      mutation: true,
      requiresAuthorization: true,
      detail: "Unichain RPC URL is not configured.",
    };
  } else if (cfg.uniswap.apiKey) {
    unichainClaim = {
      capabilityId: "unichain",
      status: "configured",
      networks: [unichainNetId],
      mutation: true,
      requiresAuthorization: true,
      detail: `Unichain RPC (${unichainNetId}) and UNISWAP_API_KEY configured; swaps require workspace authorization.`,
    };
  } else {
    unichainClaim = {
      capabilityId: "unichain",
      status: "available",
      networks: [unichainNetId],
      mutation: true,
      requiresAuthorization: true,
      detail: `Unichain RPC (${unichainNetId}) available for quoting; UNISWAP_API_KEY is not set.`,
    };
  }

  let usdt0Claim: AgentCapabilityClaim;
  if (env !== "mainnet") {
    usdt0Claim = {
      capabilityId: "usdt0",
      status: "unsupported",
      networks: ["unichain-sepolia", "hedera-testnet"],
      mutation: false,
      requiresAuthorization: true,
      detail: "USDT0 LayerZero OFT v2 contracts exist on mainnet only (no testnet USDT0 deployment).",
    };
  } else if (!allowedNetworks.includes("unichain") || !allowedOps.includes("cross-chain-transfer")) {
    usdt0Claim = {
      capabilityId: "usdt0",
      status: "unauthorized",
      networks: ["unichain-mainnet", "hedera-mainnet"],
      mutation: true,
      requiresAuthorization: true,
      detail: "Workspace policy does not permit cross-chain-transfer on Unichain/Hedera mainnet.",
    };
  } else {
    usdt0Claim = {
      capabilityId: "usdt0",
      status: "available",
      networks: ["unichain-mainnet", "hedera-mainnet"],
      mutation: true,
      requiresAuthorization: true,
      detail: "USDT0 LayerZero OFT v2 mainnet routes configured; execution requires explicit human authorization.",
    };
  }

  let ensClaim: AgentCapabilityClaim;
  if (env === "demo") {
    ensClaim = {
      capabilityId: "ens",
      status: "unavailable",
      networks: [],
      mutation: false,
      requiresAuthorization: false,
      detail: "Demo workspace skips live Ethereum ENS provider resolution.",
    };
  } else if (cfg.ens.rpcUrl) {
    ensClaim = {
      capabilityId: "ens",
      status: "configured",
      networks: [],
      mutation: false,
      requiresAuthorization: false,
      detail: `ENS_RPC_URL configured (${ctx.verifiedProvidersCount} verified workspace provider(s)).`,
    };
  } else {
    ensClaim = {
      capabilityId: "ens",
      status: "available",
      networks: [],
      mutation: false,
      requiresAuthorization: false,
      detail: `Public ENS resolution available (${ctx.verifiedProvidersCount} verified workspace provider(s)); ENS_RPC_URL not pinned.`,
    };
  }

  let x402Claim: AgentCapabilityClaim;
  if (env === "demo") {
    x402Claim = {
      capabilityId: "x402",
      status: "unavailable",
      networks: [unichainNetId],
      mutation: false,
      requiresAuthorization: true,
      detail: "Demo workspace cannot authorize live x402 evidence payments.",
    };
  } else if (!allowedOps.includes("evidence-purchase")) {
    x402Claim = {
      capabilityId: "x402",
      status: "unauthorized",
      networks: [unichainNetId],
      mutation: true,
      requiresAuthorization: true,
      detail: "Workspace policy does not allow 'evidence-purchase'.",
    };
  } else if (!cfg.x402.facilitatorUrl) {
    x402Claim = {
      capabilityId: "x402",
      status: "unavailable",
      networks: [unichainNetId],
      mutation: true,
      requiresAuthorization: true,
      detail: "X402_FACILITATOR_URL is not configured.",
    };
  } else if (ctx.verifiedProvidersCount === 0) {
    x402Claim = {
      capabilityId: "x402",
      status: "unverified",
      networks: [unichainNetId],
      mutation: true,
      requiresAuthorization: true,
      detail: "X402_FACILITATOR_URL is configured, but no authorized ENS-verified evidence provider exists in this workspace.",
    };
  } else {
    x402Claim = {
      capabilityId: "x402",
      status: "configured",
      networks: [unichainNetId],
      mutation: true,
      requiresAuthorization: true,
      detail: `x402 facilitator configured with ${ctx.verifiedProvidersCount} ENS-verified authorized provider(s).`,
    };
  }

  let hcsClaim: AgentCapabilityClaim | null = null;
  if (hcsService) {
    const hcsCaps = await hcsService.hcsCapabilities(env).catch(() => []);
    const anchorCap = hcsCaps.find((c) => c.mutation) ?? hcsCaps[0];
    if (anchorCap) {
      hcsClaim = {
        capabilityId: "hcs",
        status: anchorCap.status,
        networks: anchorCap.networks,
        mutation: anchorCap.mutation,
        requiresAuthorization: !allowedOps.includes("audit-anchor"),
        detail: anchorCap.detail,
      };
    }
  }
  if (!hcsClaim) {
    const hasTopic = ctx.activeHcsTopics.some((t) => t.network === hederaNetId) || Boolean(cfg.hedera.hcsTopicId);
    if (env === "demo") {
      hcsClaim = {
        capabilityId: "hcs",
        status: "unavailable",
        networks: [hederaNetId],
        mutation: false,
        requiresAuthorization: false,
        detail: "Demo workspace does not submit live Hedera Consensus Service messages.",
      };
    } else if (!allowedOps.includes("audit-anchor")) {
      hcsClaim = {
        capabilityId: "hcs",
        status: "unauthorized",
        networks: [hederaNetId],
        mutation: true,
        requiresAuthorization: true,
        detail: "Workspace policy does not include 'audit-anchor' in allowedOperations.",
      };
    } else if (hasTopic && hasTestnetAgentKey) {
      hcsClaim = {
        capabilityId: "hcs",
        status: "configured",
        networks: [hederaNetId],
        mutation: true,
        requiresAuthorization: false,
        detail: "HCS audit topic and Hedera testnet submitter configured.",
      };
    } else if (hasTopic) {
      hcsClaim = {
        capabilityId: "hcs",
        status: "available",
        networks: [hederaNetId],
        mutation: false,
        requiresAuthorization: false,
        detail: "HCS topic configured for Mirror Node verification; active submission signer not enabled.",
      };
    } else {
      hcsClaim = {
        capabilityId: "hcs",
        status: "unverified",
        networks: [hederaNetId],
        mutation: true,
        requiresAuthorization: false,
        detail: "No active HCS audit topic configured for this workspace.",
      };
    }
  }

  return [hederaClaim, unichainClaim, usdt0Claim, ensClaim, x402Claim, hcsClaim];
}

function toAgentIdentityRecord(row: Row): AgentIdentityRecord {
  const rec = toRecord<AgentIdentityRecord>(row);
  return {
    ...rec,
    hcsSequenceNumber: row.hcs_sequence_number != null ? String(row.hcs_sequence_number) : null,
    capabilityClaims: Array.isArray(rec.capabilityClaims) ? rec.capabilityClaims : [],
    capabilityManifest:
      rec.capabilityManifest && typeof rec.capabilityManifest === "object" ? rec.capabilityManifest : {},
  };
}

export interface WorkspaceAgentIdentitiesView {
  workspaceId: string;
  environment: FinancialEnvironment;
  settlementNetwork: NetworkId;
  identities: AgentIdentityRecord[];
  activeIdentity: AgentIdentityRecord | null;
  liveCapabilities: AgentCapabilityClaim[];
  authorityBoundary: typeof AGENT_IDENTITY_AUTHORITY_BOUNDARY;
}

/**
 * Lists persistent agent identities for a workspace under RLS alongside live verified capability claims.
 */
export async function listAgentIdentities(
  db: Database,
  userId: string,
  workspaceId: string,
  options?: { hcsService?: HcsAuditServiceContract }
): Promise<WorkspaceAgentIdentitiesView> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const { ctx, identities } = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
    const ctxData = await loadWorkspaceCapabilityContext(tx, validWorkspaceId);
    const rowsRes = await tx.query<Row>(
      `select * from agent_identities
       where workspace_id = $1
       order by case when status = 'active' then 0 else 1 end, created_at desc`,
      [validWorkspaceId]
    );
    return {
      ctx: ctxData,
      identities: rowsRes.rows.map(toAgentIdentityRecord),
    };
  });

  const liveCapabilities = await computeWorkspaceCapabilityClaims(ctx, options?.hcsService);
  const activeIdentity = identities.find((i) => i.status === "active" && i.revokedAt === null) ?? null;

  return {
    workspaceId: validWorkspaceId,
    environment: ctx.environment,
    settlementNetwork: ctx.settlementNetwork,
    identities,
    activeIdentity,
    liveCapabilities,
    authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
  };
}

export interface RegisterAgentIdentityInput {
  publicKeyCommitment: string;
  profileLabel?: string;
  environment?: FinancialEnvironment;
  erc8004TokenId?: string | number;
  erc8004Network?: "mainnet" | "sepolia";
  erc8004RpcUrl?: string;
  hcsTopicId?: string;
  hcsService?: HcsAuditServiceContract;
}

export interface RegisterAgentIdentityResult {
  identity: AgentIdentityRecord;
  manifest: CanonicalCapabilityManifestResult;
  erc8004: Erc8004RegistryInspection | null;
  hcsAnchor: HcsAnchorReceipt | null;
  authorityBoundary: typeof AGENT_IDENTITY_AUTHORITY_BOUNDARY;
}

/**
 * Registers or verifies a non-custodial HCS-14 agent identity bound to a public key commitment and capability manifest.
 * Supersedes any prior active workspace identity atomically. Never accepts private keys and never grants spending authority.
 */
export async function registerOrVerifyAgentIdentity(
  db: Database,
  userId: string,
  workspaceId: string,
  input: RegisterAgentIdentityInput
): Promise<RegisterAgentIdentityResult> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validatedCommitment = validatePublicKeyCommitment(input.publicKeyCommitment);
  const displayName = (input.profileLabel ?? "AXIOM Treasury Agent").trim();
  if (displayName.length < 2 || displayName.length > 120) {
    throw new StoreError("invalid", "profileLabel must be between 2 and 120 characters.");
  }

  if (input.hcsTopicId !== undefined && !isValidHederaAccountId(input.hcsTopicId)) {
    throw new StoreError("invalid", "hcsTopicId must use shard.realm.num format (e.g. 0.0.12345).");
  }

  const ctx = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, WRITERS);
    return loadWorkspaceCapabilityContext(tx, validWorkspaceId);
  });

  if (input.environment !== undefined && input.environment !== ctx.environment) {
    throw new StoreError("invalid", "Requested environment does not match workspace environment.");
  }

  const claims = await computeWorkspaceCapabilityClaims(ctx, input.hcsService);

  let erc8004: Erc8004RegistryInspection | null = null;
  if (input.erc8004TokenId !== undefined && input.erc8004TokenId !== null && String(input.erc8004TokenId).trim() !== "") {
    const ercNet = input.erc8004Network ?? (ctx.environment === "mainnet" ? "mainnet" : "sepolia");
    erc8004 = await inspectErc8004Registries({
      network: ercNet,
      agentTokenId: input.erc8004TokenId,
      rpcUrl: input.erc8004RpcUrl,
    });
    if (!erc8004.reachable) {
      throw new StoreError("unavailable", "ERC-8004 registry RPC could not verify the requested token ID.");
    }
    if (!erc8004.tokenInspection?.exists) {
      throw new StoreError("not_found", "Requested ERC-8004 agentTokenId does not exist on IdentityRegistry.");
    }
  }

  const controllerAccount = ctx.settlementAccountId ?? validatedCommitment.commitment;
  const manifestResult = buildCanonicalCapabilityManifest({
    workspaceId: validWorkspaceId,
    environment: ctx.environment,
    claims,
    controllerAccount,
    publicKeyCommitment: validatedCommitment.commitment,
    profileLabel: displayName,
  });

  const uaidDesc =
    validatedCommitment.keyKind === "evm_address" && !ctx.settlementAccountId
      ? buildHcs14Uaid({
          namespace: "eip155",
          network: ctx.environment === "mainnet" ? "130" : "1301",
          subjectId: validatedCommitment.commitment,
          manifestDigest: manifestResult.manifestDigest,
        })
      : buildHcs14Uaid({
          namespace: "hedera",
          network: ctx.settlementNetwork,
          subjectId: ctx.settlementAccountId ?? validatedCommitment.fingerprint.slice(0, 24),
          manifestDigest: manifestResult.manifestDigest,
        });

  let hcsAnchor: HcsAnchorReceipt | null = null;
  if (input.hcsService && ctx.environment !== "demo") {
    const cfg = readServerConfig();
    const targetNet = ctx.environment === "mainnet" ? "mainnet" : "testnet";
    const hcsCaps = await input.hcsService.hcsCapabilities(ctx.environment).catch(() => []);
    const canSubmitHcs = hcsCaps.some((c) => c.mutation && c.status === "configured");
    const candidateTopic =
      input.hcsTopicId?.trim() ??
      ctx.activeHcsTopics.find((t) => t.network === ctx.settlementNetwork)?.topicId ??
      cfg.hedera.hcsTopicId;

    if (canSubmitHcs && candidateTopic && isValidHederaAccountId(candidateTopic)) {
      const receipt = await input.hcsService
        .submitCustomHcsMessage(targetNet, candidateTopic, {
          schema: "axiom.hcs14.agent_identity.v1",
          workspaceId: validWorkspaceId,
          environment: ctx.environment,
          hcs14Uaid: uaidDesc.uaid,
          did: uaidDesc.did,
          manifestHash: manifestResult.manifestDigest,
          controllerAccount,
          authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
        })
        .catch(() => null);
      if (
        receipt &&
        isValidHederaAccountId(receipt.topicId) &&
        /^\d+$/.test(receipt.sequenceNumber) &&
        BigInt(receipt.sequenceNumber) > BigInt(0)
      ) {
        hcsAnchor = receipt;
      }
    }
  }

  const registrationState: AgentIdentityRecord["registrationState"] = erc8004?.tokenInspection?.exists
    ? "erc8004_registered"
    : hcsAnchor
      ? "hcs_anchored"
      : "local_only";

  const identity = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, WRITERS);
    await tx.query("select 1 from workspaces where id = $1 for update", [validWorkspaceId]);

    const duplicate = (
      await tx.query<Row>(
        "select id, status from agent_identities where workspace_id = $1 and hcs14_uaid = $2",
        [validWorkspaceId, uaidDesc.uaid]
      )
    ).rows[0];
    if (duplicate) {
      throw new StoreError(
        "conflict",
        "An agent identity with this UAID and capability manifest already exists; use rotation to update keys."
      );
    }

    const priorActive = (
      await tx.query<Row>(
        `update agent_identities
         set status = 'rotated',
             revoked_at = now(),
             revocation_reason = 'Superseded by replacement identity registration.',
             updated_at = now()
         where workspace_id = $1 and status = 'active'
         returning id`,
        [validWorkspaceId]
      )
    ).rows[0];

    const inserted = (
      await tx.query<Row>(
        `insert into agent_identities (
           workspace_id, environment, controller_user_id, controller_account,
           hcs14_uaid, did, display_name, capability_manifest, manifest_hash,
           capability_claims, status, registration_state,
           hcs_topic_id, hcs_sequence_number, hcs_consensus_timestamp, hcs_transaction_id,
           erc8004_chain_id, erc8004_registry, erc8004_agent_id, erc8004_tx_hash,
           rotated_from_id
         ) values (
           $1, $2, $3, $4,
           $5, $6, $7, $8, $9,
           $10, 'active', $11,
           $12, $13, $14, $15,
           $16, $17, $18, null,
           $19
         ) returning *`,
        [
          validWorkspaceId,
          ctx.environment,
          userId,
          controllerAccount,
          uaidDesc.uaid,
          uaidDesc.did,
          displayName,
          JSON.stringify(manifestResult.manifest),
          manifestResult.manifestDigest,
          JSON.stringify(claims),
          registrationState,
          hcsAnchor?.topicId ?? null,
          hcsAnchor?.sequenceNumber ?? null,
          hcsAnchor?.consensusTimestamp ?? null,
          hcsAnchor?.transactionId ?? null,
          erc8004?.chainId ?? null,
          erc8004?.identityRegistry.address ?? null,
          erc8004?.tokenInspection?.tokenId ?? null,
          priorActive ? (priorActive.id as string) : null,
        ]
      )
    ).rows[0];

    const record = toAgentIdentityRecord(inserted);

    await appendAuditInTx(tx, validWorkspaceId, {
      recordType: "independent_verification",
      payload: {
        event: "agent_identity_registered",
        identityId: record.id,
        hcs14Uaid: record.hcs14Uaid,
        did: record.did,
        manifestHash: record.manifestHash,
        controllerAccount: record.controllerAccount,
        registrationState: record.registrationState,
        rotatedFromId: record.rotatedFromId,
        erc8004Status: erc8004?.erc8004Status ?? null,
        erc8004AgentId: record.erc8004AgentId,
        hcsAnchored: Boolean(hcsAnchor),
        authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, stage, event_type, detail)
       values ($1, 'verify', 'agent_identity_registered', $2)`,
      [
        validWorkspaceId,
        JSON.stringify({
          identityId: record.id,
          hcs14Uaid: record.hcs14Uaid,
          did: record.did,
          manifestHash: record.manifestHash,
          registrationState: record.registrationState,
          authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
        }),
      ]
    );

    return record;
  });

  return {
    identity,
    manifest: manifestResult,
    erc8004,
    hcsAnchor,
    authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
  };
}

export interface RotateOrRevokeAgentIdentityInput {
  action: "rotate" | "revoke";
  newPublicKeyCommitment?: string;
  reason?: string;
  hcsService?: HcsAuditServiceContract;
}

export interface RotateOrRevokeAgentIdentityResult {
  identity: AgentIdentityRecord;
  previousIdentity: AgentIdentityRecord | null;
  authorityBoundary: typeof AGENT_IDENTITY_AUTHORITY_BOUNDARY;
}

/**
 * Rotates an active agent identity to a new public key commitment or revokes it permanently.
 * Requires APPROVERS workspace role and logs immutable audit trail entries.
 */
export async function rotateOrRevokeAgentIdentity(
  db: Database,
  userId: string,
  workspaceId: string,
  identityId: string,
  input: RotateOrRevokeAgentIdentityInput
): Promise<RotateOrRevokeAgentIdentityResult> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validIdentityId = requireUuid(identityId, "agent identity");
  if (input.action !== "rotate" && input.action !== "revoke") {
    throw new StoreError("invalid", "Action must be 'rotate' or 'revoke'.");
  }

  const nextCommitment =
    input.action === "rotate" ? validatePublicKeyCommitment(input.newPublicKeyCommitment) : null;

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, APPROVERS);
    await tx.query("select 1 from workspaces where id = $1 for update", [validWorkspaceId]);

    const currentRow = (
      await tx.query<Row>(
        "select * from agent_identities where workspace_id = $1 and id = $2 for update",
        [validWorkspaceId, validIdentityId]
      )
    ).rows[0];
    if (!currentRow) {
      throw new StoreError("not_found", "Agent identity not found in this workspace.");
    }
    const current = toAgentIdentityRecord(currentRow);
    if (current.status !== "active" || current.revokedAt !== null) {
      throw new StoreError("conflict", `Cannot ${input.action} an agent identity with status '${current.status}'.`);
    }

    if (input.action === "revoke") {
      const reason = input.reason?.trim() || "Revoked by workspace approver.";
      const revokedRow = (
        await tx.query<Row>(
          `update agent_identities
           set status = 'revoked',
               revoked_at = now(),
               revocation_reason = $3,
               updated_at = now()
           where workspace_id = $1 and id = $2
           returning *`,
          [validWorkspaceId, validIdentityId, reason]
        )
      ).rows[0];
      const revoked = toAgentIdentityRecord(revokedRow);

      await appendAuditInTx(tx, validWorkspaceId, {
        recordType: "independent_verification",
        payload: {
          event: "agent_identity_revoked",
          identityId: revoked.id,
          hcs14Uaid: revoked.hcs14Uaid,
          did: revoked.did,
          manifestHash: revoked.manifestHash,
          revocationReason: reason,
          authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
        },
      });

      await tx.query(
        `insert into agent_events (workspace_id, stage, event_type, detail)
         values ($1, 'verify', 'agent_identity_revoked', $2)`,
        [
          validWorkspaceId,
          JSON.stringify({ identityId: revoked.id, hcs14Uaid: revoked.hcs14Uaid, reason }),
        ]
      );

      return {
        identity: revoked,
        previousIdentity: null,
        authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
      };
    }

    const committed = nextCommitment!;
    const prevCommitment =
      typeof current.capabilityManifest?.publicKeyCommitment === "string"
        ? current.capabilityManifest.publicKeyCommitment
        : null;
    if (prevCommitment && prevCommitment === committed.commitment) {
      throw new StoreError(
        "invalid",
        "newPublicKeyCommitment must differ from the current active identity key commitment."
      );
    }

    const ctx = await loadWorkspaceCapabilityContext(tx, validWorkspaceId);
    const claims = await computeWorkspaceCapabilityClaims(ctx, input.hcsService);
    const controllerAccount = ctx.settlementAccountId ?? committed.commitment;

    const manifestResult = buildCanonicalCapabilityManifest({
      workspaceId: validWorkspaceId,
      environment: ctx.environment,
      claims,
      controllerAccount,
      publicKeyCommitment: committed.commitment,
      profileLabel: current.displayName,
      rotatedFromId: current.id,
    });

    const uaidDesc =
      committed.keyKind === "evm_address" && !ctx.settlementAccountId
        ? buildHcs14Uaid({
            namespace: "eip155",
            network: ctx.environment === "mainnet" ? "130" : "1301",
            subjectId: committed.commitment,
            manifestDigest: manifestResult.manifestDigest,
          })
        : buildHcs14Uaid({
            namespace: "hedera",
            network: ctx.settlementNetwork,
            subjectId: ctx.settlementAccountId ?? committed.fingerprint.slice(0, 24),
            manifestDigest: manifestResult.manifestDigest,
          });

    const reason = input.reason?.trim() || "Rotated to successor public key commitment.";
    const rotatedOldRow = (
      await tx.query<Row>(
        `update agent_identities
         set status = 'rotated',
             revoked_at = now(),
             revocation_reason = $3,
             updated_at = now()
         where workspace_id = $1 and id = $2
         returning *`,
        [validWorkspaceId, validIdentityId, reason]
      )
    ).rows[0];
    const previousIdentity = toAgentIdentityRecord(rotatedOldRow);

    const newRow = (
      await tx.query<Row>(
        `insert into agent_identities (
           workspace_id, environment, controller_user_id, controller_account,
           hcs14_uaid, did, display_name, capability_manifest, manifest_hash,
           capability_claims, status, registration_state, rotated_from_id
         ) values (
           $1, $2, $3, $4,
           $5, $6, $7, $8, $9,
           $10, 'active', 'local_only', $11
         ) returning *`,
        [
          validWorkspaceId,
          ctx.environment,
          userId,
          controllerAccount,
          uaidDesc.uaid,
          uaidDesc.did,
          current.displayName,
          JSON.stringify(manifestResult.manifest),
          manifestResult.manifestDigest,
          JSON.stringify(claims),
          current.id,
        ]
      )
    ).rows[0];
    const identity = toAgentIdentityRecord(newRow);

    await appendAuditInTx(tx, validWorkspaceId, {
      recordType: "independent_verification",
      payload: {
        event: "agent_identity_rotated",
        previousIdentityId: previousIdentity.id,
        newIdentityId: identity.id,
        previousUaid: previousIdentity.hcs14Uaid,
        newUaid: identity.hcs14Uaid,
        manifestHash: identity.manifestHash,
        reason,
        authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, stage, event_type, detail)
       values ($1, 'verify', 'agent_identity_rotated', $2)`,
      [
        validWorkspaceId,
        JSON.stringify({
          previousIdentityId: previousIdentity.id,
          newIdentityId: identity.id,
          previousUaid: previousIdentity.hcs14Uaid,
          newUaid: identity.hcs14Uaid,
          reason,
        }),
      ]
    );

    return {
      identity,
      previousIdentity,
      authorityBoundary: AGENT_IDENTITY_AUTHORITY_BOUNDARY,
    };
  });
}

export interface CapabilityVerificationResult {
  allowedIdentity: boolean;
  verifiedCapability: boolean;
  grantsSpendingAuthority: false;
  reason: string;
}

/**
 * Verifies whether an agent identity is active and declares a verified capability claim.
 * Revoked or rotated identities ALWAYS fail closed, and grantsSpendingAuthority is ALWAYS false.
 */
export function verifyAgentCapabilityClaim(
  identity: AgentIdentityRecord,
  capabilityName: string
): CapabilityVerificationResult {
  if (!identity || identity.status !== "active" || identity.revokedAt !== null) {
    return {
      allowedIdentity: false,
      verifiedCapability: false,
      grantsSpendingAuthority: false,
      reason: `Agent identity is ${identity?.status ?? "missing"} and cannot attest capabilities.`,
    };
  }

  const manifest = identity.capabilityManifest as Record<string, unknown> | null | undefined;
  if (manifest && manifest.schemaVersion === "axiom.hcs14.capability-manifest.v1") {
    const computedHash = sha256Hex(canonicalJson(manifest));
    if (computedHash !== identity.manifestHash) {
      return {
        allowedIdentity: false,
        verifiedCapability: false,
        grantsSpendingAuthority: false,
        reason: "Capability manifest digest does not match recorded manifestHash.",
      };
    }
  }

  const target = capabilityName.trim();
  if (!target) {
    return {
      allowedIdentity: true,
      verifiedCapability: false,
      grantsSpendingAuthority: false,
      reason: "Capability name must be provided.",
    };
  }

  const claim = (identity.capabilityClaims ?? []).find(
    (c) => c.capabilityId === target || c.capabilityId.startsWith(`${target}.`)
  );
  if (!claim) {
    return {
      allowedIdentity: true,
      verifiedCapability: false,
      grantsSpendingAuthority: false,
      reason: `Capability '${target}' is not declared in this agent identity manifest.`,
    };
  }

  const isPositive = claim.status === "configured" || claim.status === "available";
  if (!isPositive) {
    return {
      allowedIdentity: true,
      verifiedCapability: false,
      grantsSpendingAuthority: false,
      reason: `Capability '${claim.capabilityId}' is ${claim.status}: ${claim.detail}`,
    };
  }

  return {
    allowedIdentity: true,
    verifiedCapability: true,
    grantsSpendingAuthority: false,
    reason: `Capability '${claim.capabilityId}' is ${claim.status}; identity attests provenance and capability only and grants zero spending authority.`,
  };
}
