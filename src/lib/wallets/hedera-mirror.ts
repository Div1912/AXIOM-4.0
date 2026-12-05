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
  balance?: number;
  decimals?: number;
}

interface MirrorAccountTokensResponse {
  tokens?: MirrorTokenRelationship[];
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

export async function inspectHederaAccount(
  accountId: string,
  network: HederaEnvironment,
  mirrorUrlOverride?: string
): Promise<HederaAccountInspection> {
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

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8500);

  try {
    const base = (mirrorUrlOverride ?? netConfig.rpcOrMirrorUrl).replace(/\/$/, "");
    const [accountRes, tokensRes] = await Promise.all([
      fetch(`${base}/api/v1/accounts/${encodeURIComponent(trimmed)}`, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      }),
      fetch(
        `${base}/api/v1/accounts/${encodeURIComponent(trimmed)}/tokens?limit=100`,
        {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        }
      ),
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

    if (tokensRes.ok) {
      const tokensJson =
        (await tokensRes.json()) as MirrorAccountTokensResponse;
      const list = Array.isArray(tokensJson.tokens) ? tokensJson.tokens : [];
      associatedTokenCount = list.length;

      const usdcRel = list.find(
        (t) => t.token_id === netConfig.usdcAsset.identifier
      );

      if (usdcRel) {
        usdcAssociated = true;
        const decimals =
          typeof usdcRel.decimals === "number"
            ? usdcRel.decimals
            : netConfig.usdcAsset.decimals;
        const rawBal = typeof usdcRel.balance === "number" ? usdcRel.balance : 0;
        usdcBalance = formatTokenUnits(rawBal, decimals);
        usdcBaseUnits = Math.trunc(rawBal).toString();
      } else {
        usdcAssociated = false;
        usdcBalance = null;
        usdcBaseUnits = "0";
      }

      for (const t of list.slice(0, 6)) {
        if (!t.token_id || t.token_id === netConfig.usdcAsset.identifier) {
          continue;
        }
        const dec = typeof t.decimals === "number" ? t.decimals : 0;
        const raw = typeof t.balance === "number" ? t.balance : 0;
        otherTokens.push({
          tokenId: t.token_id,
          symbol: t.token_id,
          decimals: dec,
          balanceFormatted: formatTokenUnits(raw, dec),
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

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8500);
  try {
    const base = (mirrorUrlOverride ?? netConfig.rpcOrMirrorUrl).replace(/\/$/, "");
    const res = await fetch(
      `${base}/api/v1/transactions?account.id=${encodeURIComponent(
        trimmed
      )}&limit=${limit}&order=desc`,
      { headers: { Accept: "application/json" }, signal: controller.signal }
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
}
