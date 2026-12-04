import { UNICHAIN_NETWORKS } from "@/lib/networks";
import type { EvmWalletId, UnichainEnvironment } from "@/types/onboarding";

export interface EIP1193Provider {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  removeListener?(event: string, listener: (...args: unknown[]) => void): void;
  isMetaMask?: boolean;
  isCoinbaseWallet?: boolean;
  isRabby?: boolean;
  disconnect?(): Promise<void>;
}

export interface EIP6963ProviderInfo {
  uuid: string;
  name: string;
  icon: string;
  rdns: string;
}

export interface DiscoveredEvmProvider {
  id: EvmWalletId;
  key: string;
  name: string;
  rdns: string | null;
  iconDataUrl: string | null;
  provider: EIP1193Provider;
}

export interface EvmConnectionOutcome {
  address: string;
  chainId: number;
  walletId: EvmWalletId;
  walletName: string;
  providerRdns: string | null;
  provider: EIP1193Provider;
}

declare global {
  interface Window {
    ethereum?: EIP1193Provider & {
      providers?: EIP1193Provider[];
    };
  }
}

export function isEvmUserRejectedError(err: unknown): boolean {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (code === 4001) return true;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes("user rejected") ||
      msg.includes("user denied") ||
      msg.includes("rejected the request") ||
      msg.includes("closed modal")
    );
  }
  return false;
}

export function parseChainId(rawChainId: unknown): number | null {
  if (typeof rawChainId === "number" && Number.isFinite(rawChainId)) {
    return rawChainId;
  }
  if (typeof rawChainId === "string") {
    const trimmed = rawChainId.trim();
    if (trimmed.startsWith("0x") || trimmed.startsWith("0X")) {
      const parsed = Number.parseInt(trimmed, 16);
      return Number.isFinite(parsed) ? parsed : null;
    }
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Discovers installed EVM browser wallets via EIP-6963 first, then falls back
 * to window.ethereum when no EIP-6963 announcements are received.
 */
export async function discoverEvmProviders(): Promise<DiscoveredEvmProvider[]> {
  if (typeof window === "undefined") return [];

  const discovered: DiscoveredEvmProvider[] = [];
  const seenRdnsOrName = new Set<string>();

  const onAnnounce = (event: Event) => {
    const customEvent = event as CustomEvent<{
      info?: EIP6963ProviderInfo;
      provider?: EIP1193Provider;
    }>;
    const info = customEvent.detail?.info;
    const provider = customEvent.detail?.provider;
    if (!info || !provider) return;

    const dedupeKey = info.rdns || info.name;
    if (seenRdnsOrName.has(dedupeKey)) return;
    seenRdnsOrName.add(dedupeKey);

    const isMetaMask =
      info.rdns === "io.metamask" ||
      info.name.toLowerCase().includes("metamask");

    discovered.push({
      id: isMetaMask ? "metamask" : "injected-eip6963",
      key: info.uuid || dedupeKey,
      name: info.name,
      rdns: info.rdns ?? null,
      iconDataUrl: info.icon ?? null,
      provider,
    });
  };

  window.addEventListener("eip6963:announceProvider", onAnnounce);
  window.dispatchEvent(new Event("eip6963:requestProvider"));

  await new Promise((resolve) => setTimeout(resolve, 180));
  window.removeEventListener("eip6963:announceProvider", onAnnounce);

  if (discovered.length === 0 && window.ethereum) {
    const candidates = Array.isArray(window.ethereum.providers)
      ? window.ethereum.providers
      : [window.ethereum];

    candidates.forEach((prov, idx) => {
      const name = prov.isMetaMask
        ? "MetaMask"
        : prov.isRabby
          ? "Rabby Wallet"
          : prov.isCoinbaseWallet
            ? "Coinbase Wallet"
            : "Browser EVM Wallet";
      if (seenRdnsOrName.has(name)) return;
      seenRdnsOrName.add(name);
      discovered.push({
        id: prov.isMetaMask ? "metamask" : "injected-eip6963",
        key: `legacy-evm-${idx}`,
        name,
        rdns: prov.isMetaMask ? "io.metamask" : null,
        iconDataUrl: null,
        provider: prov,
      });
    });
  }

  return discovered;
}

export async function connectEvmProvider(
  target: DiscoveredEvmProvider
): Promise<EvmConnectionOutcome> {
  const accountsRaw = await target.provider.request({
    method: "eth_requestAccounts",
  });
  const accounts = Array.isArray(accountsRaw) ? accountsRaw : [];
  const address = typeof accounts[0] === "string" ? accounts[0] : null;
  if (!address) {
    throw new Error("No EVM account was returned by the wallet.");
  }

  const chainHex = await target.provider.request({ method: "eth_chainId" });
  const chainId = parseChainId(chainHex) ?? 1;

  return {
    address,
    chainId,
    walletId: target.id,
    walletName: target.name,
    providerRdns: target.rdns,
    provider: target.provider,
  };
}

export async function connectWalletConnectEvm(
  targetEnv: UnichainEnvironment
): Promise<EvmConnectionOutcome> {
  const projectId = (
    process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? ""
  ).trim();
  if (!projectId) {
    throw new Error(
      "NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is not configured. WalletConnect EVM pairing requires a WalletConnect Cloud Project ID."
    );
  }

  const { EthereumProvider } = await import(
    "@walletconnect/ethereum-provider"
  );
  const net = UNICHAIN_NETWORKS[targetEnv];
  const primaryChain = net.numericChainId ?? 1301;

  const wcProvider = await EthereumProvider.init({
    projectId,
    chains: [primaryChain],
    optionalChains: [130, 1301],
    showQrModal: true,
    rpcMap: {
      130: UNICHAIN_NETWORKS["unichain-mainnet"].rpcOrMirrorUrl,
      1301: UNICHAIN_NETWORKS["unichain-sepolia"].rpcOrMirrorUrl,
    },
    metadata: {
      name: "AXIOM 4.0",
      description: "AXIOM Treasury Onboarding — Optional Unichain Sourcing",
      url:
        typeof window !== "undefined"
          ? window.location.origin
          : "https://axiom.treasury.local",
      icons: [],
    },
  });

  const accounts = await wcProvider.enable();
  const address = accounts[0];
  if (!address) {
    throw new Error("WalletConnect session approved with zero EVM accounts.");
  }

  return {
    address,
    chainId: wcProvider.chainId || primaryChain,
    walletId: "walletconnect-evm",
    walletName: "WalletConnect (EVM)",
    providerRdns: "walletconnect",
    provider: wcProvider as unknown as EIP1193Provider,
  };
}

export async function switchToUnichainNetwork(
  provider: EIP1193Provider,
  targetEnv: UnichainEnvironment
): Promise<number> {
  const net = UNICHAIN_NETWORKS[targetEnv];
  const hexChainId = net.hexChainId ?? "0x515";
  const numericChainId = net.numericChainId ?? 1301;

  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: hexChainId }],
    });
    return numericChainId;
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : null;

    if (code === 4902) {
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: hexChainId,
            chainName: net.name,
            nativeCurrency: net.nativeCurrency,
            rpcUrls: [net.rpcOrMirrorUrl],
            blockExplorerUrls: [net.explorerUrl],
          },
        ],
      });
      return numericChainId;
    }

    throw err;
  }
}

export async function restoreInjectedEvmSession(
  providers: DiscoveredEvmProvider[]
): Promise<EvmConnectionOutcome | null> {
  for (const item of providers) {
    try {
      const rawAccounts = await item.provider.request({
        method: "eth_accounts",
      });
      const accounts = Array.isArray(rawAccounts) ? rawAccounts : [];
      if (typeof accounts[0] === "string" && accounts[0].length > 0) {
        const chainRaw = await item.provider.request({ method: "eth_chainId" });
        return {
          address: accounts[0],
          chainId: parseChainId(chainRaw) ?? 1,
          walletId: item.id,
          walletName: item.name,
          providerRdns: item.rdns,
          provider: item.provider,
        };
      }
    } catch {
      // Skip providers that throw on passive eth_accounts
    }
  }
  return null;
}
