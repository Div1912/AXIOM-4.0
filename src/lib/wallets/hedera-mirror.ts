import { HEDERA_NETWORKS, isValidHederaAccountId } from "@/lib/networks";
import type {
  HederaAccountInspection,
  HederaEnvironment,
  HederaTokenSummary,
} from "@/types/onboarding";

interface MirrorAccountResponse {
  account?: string;
  evm_address?: string;
  balance?: {
    balance?: number;
    timestamp?: string;
  };
}

interface MirrorTokenRelationship {
  token_id?: string;
  balance?: number | string;
  decimals?: number;
}

interface MirrorAccountTokensResponse {
  tokens?: MirrorTokenRelationship[];
  links?: {
    next?: string | null;
  };
}

export interface InspectHederaOptions {
  mirrorUrlOverride?: string;
  forceFresh?: boolean;
}

const MIRROR_FRESH_HEADERS: Record<string, string> = {
  Accept: "application/json",
  "Cache-Control": "no-cache, no-store, max-age=0",
  Pragma: "no-cache",
};

function mirrorFetchInit(signal: AbortSignal, _forceFresh = true): RequestInit {
  void _forceFresh;
  return {
    cache: "no-store",
    headers: MIRROR_FRESH_HEADERS,
    signal,
  };
}

function parseTokenRawBalance(balance: number | string | undefined): { num: number; baseUnits: string } {
  if (typeof balance === "string") {
    const trimmed = balance.trim();
    const num = Number(trimmed);
    if (/^\d+$/.test(trimmed)) return { num: Number.isFinite(num) ? num : 0, baseUnits: trimmed };
    return { num: Number.isFinite(num) ? num : 0, baseUnits: Number.isFinite(num) ? Math.trunc(num).toString() : "0" };
  }
  const num = typeof balance === "number" && Number.isFinite(balance) ? balance : 0;
  return { num, baseUnits: Math.trunc(num).toString() };
}

function formatTinybarsToHbar(tinybars: number): string {
  const hbar = tinybars / 100_000_000;
  return hbar.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

function formatTokenUnits(rawBalance: number, decimals: number): string {
  const divisor = Math.pow(10, decimals);
  const value = rawBalance / divisor;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.min(decimals, 4),
  });
}

const inflightAccountInspections = new Map<string, Promise<HederaAccountInspection>>();
const inflightTxFeeds = new Map<string, Promise<HederaTransactionFeed>>();

export async function inspectHederaAccount(
  accountId: string,
  network: HederaEnvironment,
  mirrorOrOptions?: string | InspectHederaOptions
): Promise<HederaAccountInspection> {
  const mirrorUrlOverride =
    typeof mirrorOrOptions === "string" ? mirrorOrOptions : mirrorOrOptions?.mirrorUrlOverride;
  const forceFresh =
    typeof mirrorOrOptions === "string" ? true : (mirrorOrOptions?.forceFresh ?? true);
  const trimmed = accountId.trim();
  const netConfig = HEDERA_NETWORKS[network];

  if (!isValidHederaAccountId(trimmed)) {
    return {
      accountId: trimmed,
      network,
      status: "error",
      existsOnNetwork: null,
      evmAddress: null,
      hbarBalance: null,
      usdcBalance: null,
      usdcAssociated: null,
      associatedTokenCount: null,
      otherTokens: [],
      fetchedAt: null,
      error: "Invalid Hedera Account ID format. Expected shard.realm.num (e.g. 0.0.12345).",
    };
  }

  const base = (mirrorUrlOverride ?? netConfig.rpcOrMirrorUrl).replace(/\/$/, "");
  const inflightKey = `${network}:${trimmed}:${base}`;
  const existing = inflightAccountInspections.get(inflightKey);
  if (existing) return existing;

  const promise = (async (): Promise<HederaAccountInspection> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6_000);

    try {
      const encodedAccount = encodeURIComponent(trimmed);
      const usdcTokenId = netConfig.usdcAsset.identifier;
      const reqInit = mirrorFetchInit(controller.signal, forceFresh);
      const [accountRes, usdcTokenRes, tokensRes] = await Promise.all([
        fetch(`${base}/api/v1/accounts/${encodedAccount}`, reqInit),
        fetch(
          `${base}/api/v1/accounts/${encodedAccount}/tokens?token.id=${encodeURIComponent(usdcTokenId)}`,
          reqInit
        ),
        fetch(`${base}/api/v1/accounts/${encodedAccount}/tokens?limit=100`, reqInit),
      ]);

    if (accountRes.status === 404) {
      return {
        accountId: trimmed,
        network,
        status: "unavailable",
        existsOnNetwork: false,
        evmAddress: null,
        hbarBalance: null,
        usdcBalance: null,
        usdcAssociated: null,
        associatedTokenCount: null,
        otherTokens: [],
        fetchedAt: new Date().toISOString(),
        error: `Account ${trimmed} was not found on ${netConfig.name}. Verify that your connected wallet is on ${netConfig.name}.`,
      };
    }

    if (!accountRes.ok) {
      throw new Error(
        `Hedera Mirror Node returned HTTP ${accountRes.status} for account lookup.`
      );
    }

    const accountJson = (await accountRes.json()) as MirrorAccountResponse;
    const tinybars = accountJson.balance?.balance;
    const hbarBalance =
      typeof tinybars === "number" ? formatTinybarsToHbar(tinybars) : null;
    const hbarTinybars =
      typeof tinybars === "number" && Number.isFinite(tinybars)
        ? Math.trunc(tinybars).toString()
        : null;

    let usdcAssociated: boolean | null = null;
    let usdcBalance: string | null = null;
    let usdcBaseUnits: string | null = null;
    let associatedTokenCount: number | null = null;
    const otherTokens: HederaTokenSummary[] = [];

    const listJson = tokensRes.ok
      ? ((await tokensRes.json()) as MirrorAccountTokensResponse)
      : null;
    const list = listJson && Array.isArray(listJson.tokens) ? listJson.tokens : [];
    if (tokensRes.ok) {
      associatedTokenCount = list.length;
    }

    let usdcRel: MirrorTokenRelationship | undefined;
    if (usdcTokenRes.ok) {
      const usdcJson = (await usdcTokenRes.json()) as MirrorAccountTokensResponse;
      const usdcMatches = Array.isArray(usdcJson.tokens) ? usdcJson.tokens : [];
      usdcRel = usdcMatches.find((t) => t.token_id === usdcTokenId) ?? usdcMatches[0];
    }
    if (!usdcRel && tokensRes.ok) {
      usdcRel = list.find((t) => t.token_id === usdcTokenId);
    }

    if (usdcRel) {
      // An existing token relationship with balance 0 is still associated on Hedera HTS.
      usdcAssociated = true;
      const decimals =
        typeof usdcRel.decimals === "number"
          ? usdcRel.decimals
          : netConfig.usdcAsset.decimals;
      const parsedBal = parseTokenRawBalance(usdcRel.balance);
      usdcBalance = formatTokenUnits(parsedBal.num, decimals);
      usdcBaseUnits = parsedBal.baseUnits;
    } else if (usdcTokenRes.ok || (tokensRes.ok && !listJson?.links?.next)) {
      usdcAssociated = false;
      usdcBalance = null;
      usdcBaseUnits = "0";
    }

    if (tokensRes.ok) {
      for (const t of list.slice(0, 6)) {
        if (!t.token_id || t.token_id === usdcTokenId) {
          continue;
        }
        const dec = typeof t.decimals === "number" ? t.decimals : 0;
        const parsedOther = parseTokenRawBalance(t.balance);
        otherTokens.push({
          tokenId: t.token_id,
          symbol: t.token_id,
          decimals: dec,
          balanceFormatted: formatTokenUnits(parsedOther.num, dec),
        });
      }
    }

    return {
      accountId: accountJson.account ?? trimmed,
      network,
      status: "ready",
      existsOnNetwork: true,
      evmAddress: accountJson.evm_address ?? null,
      hbarBalance,
      usdcBalance,
      hbarTinybars,
      usdcBaseUnits,
      usdcAssociated,
      associatedTokenCount,
      otherTokens,
      fetchedAt: new Date().toISOString(),
      error: null,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    return {
      accountId: trimmed,
      network,
      status: "error",
      existsOnNetwork: null,
      evmAddress: null,
      hbarBalance: null,
      usdcBalance: null,
      usdcAssociated: null,
      associatedTokenCount: null,
      otherTokens: [],
      fetchedAt: null,
      error: isAbort
        ? `Hedera Mirror Node request timed out (${netConfig.name}). Balances could not be verified.`
        : err instanceof Error
          ? err.message
          : "Unable to query Hedera Mirror Node.",
    };
    } finally {
      clearTimeout(timeout);
    }
  })().finally(() => {
    inflightAccountInspections.delete(inflightKey);
  });

  inflightAccountInspections.set(inflightKey, promise);
  return promise;
}

export interface MirrorTransactionSummary {
  transactionId: string;
  name: string;
  result: string;
  consensusTimestamp: string;
  timestampIso: string;
  chargedFeeHbar: string;
  entityId: string | null;
  explorerUrl: string;
}

export interface HederaTransactionFeed {
  status: "ready" | "unavailable" | "error";
  transactions: MirrorTransactionSummary[];
  error: string | null;
}

interface MirrorTxResponse {
  transactions?: Array<{
    transaction_id?: string;
    name?: string;
    result?: string;
    consensus_timestamp?: string;
    charged_tx_fee?: number;
    entity_id?: string | null;
  }>;
}

function mirrorTsToIso(ts?: string): string {
  if (!ts) return new Date(0).toISOString();
  const sec = Number.parseFloat(ts);
  if (!Number.isFinite(sec) || sec <= 0) return new Date(0).toISOString();
  return new Date(Math.floor(sec * 1000)).toISOString();
}

export async function fetchHederaAccountTransactions(
  accountId: string,
  network: HederaEnvironment,
  limit = 10,
  mirrorUrlOverride?: string
): Promise<HederaTransactionFeed> {
  const trimmed = accountId.trim();
  const netConfig = HEDERA_NETWORKS[network];
  if (!isValidHederaAccountId(trimmed)) {
    return { status: "error", transactions: [], error: "Invalid Hedera Account ID." };
  }

  const base = (mirrorUrlOverride ?? netConfig.rpcOrMirrorUrl).replace(/\/$/, "");
  const inflightKey = `${network}:${trimmed}:${limit}:${base}`;
  const existing = inflightTxFeeds.get(inflightKey);
  if (existing) return existing;

  const promise = (async (): Promise<HederaTransactionFeed> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6_000);
    try {
      const res = await fetch(
        `${base}/api/v1/transactions?account.id=${encodeURIComponent(
          trimmed
        )}&limit=${limit}&order=desc`,
        mirrorFetchInit(controller.signal, true)
      );
      if (!res.ok) {
        return {
          status: res.status === 404 ? "unavailable" : "error",
          transactions: [],
          error: `Mirror Node returned HTTP ${res.status}`,
        };
      }
      const json = (await res.json()) as MirrorTxResponse;
      const txs: MirrorTransactionSummary[] = (json.transactions ?? [])
        .filter((t) => Boolean(t.transaction_id))
        .map((t) => {
          const txId = t.transaction_id ?? "";
          const feeTiny = typeof t.charged_tx_fee === "number" ? t.charged_tx_fee : 0;
          return {
            transactionId: txId,
            name: t.name ?? "TRANSACTION",
            result: t.result ?? "UNKNOWN",
            consensusTimestamp: t.consensus_timestamp ?? "",
            timestampIso: mirrorTsToIso(t.consensus_timestamp),
            chargedFeeHbar: `${formatTinybarsToHbar(feeTiny)} HBAR`,
            entityId: t.entity_id ?? null,
            explorerUrl: `${netConfig.explorerUrl}/transaction/${encodeURIComponent(txId)}`,
          };
        });
      return { status: "ready", transactions: txs, error: null };
    } catch (err) {
      return {
        status: "error",
        transactions: [],
        error:
          err instanceof Error ? err.message : "Failed to load Hedera transactions.",
      };
    } finally {
      clearTimeout(timeout);
    }
  })().finally(() => {
    inflightTxFeeds.delete(inflightKey);
  });

  inflightTxFeeds.set(inflightKey, promise);
  return promise;
}
