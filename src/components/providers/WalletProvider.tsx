"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { EthereumWallet, SupabaseClient } from "@supabase/supabase-js";
import { getEvmChainLabel } from "@/lib/networks";
import { apiRequest, getSupabase, initSupabase } from "@/lib/supabase";
import {
  connectEvmProvider,
  connectWalletConnectEvm,
  discoverEvmProviders,
  isEvmUserRejectedError,
  parseChainId,
  restoreInjectedEvmSession,
  switchToUnichainNetwork,
  type DiscoveredEvmProvider,
  type EIP1193Provider,
} from "@/lib/wallets/evm-wallet";
import {
  connectHederaExtension,
  connectHederaWalletConnect,
  detectHederaExtensions,
  disconnectHederaSession,
  hasWalletConnectProjectId,
  isHederaUserRejectedError,
  restoreHederaSession,
  verifyHederaOwnershipSignature,
  type DetectedHederaExtension,
} from "@/lib/wallets/hedera-wallet";
import { clearServerWorkspaceIdCache } from "@/lib/workspace-api";
import { purgeAuthenticatedLocalSessionData } from "@/lib/workspace-storage";
import type { VerifiedWalletRecord } from "@/types/finance";
import type {
  ConnectedWallet,
  EvmWalletConnection,
  HederaEnvironment,
  HederaWalletConnection,
  UnichainEnvironment,
} from "@/types/onboarding";

// Ownership is never client state: it is derived from wallets the server verified for the signed-in user.
type HederaState = Omit<HederaWalletConnection, "verifiedOwnership">;

const INITIAL_HEDERA: HederaState = {
  connected: false,
  status: "disconnected",
  walletId: null,
  walletName: null,
  accountId: null,
  network: null,
  sessionTopic: null,
  extensionId: null,
  error: null,
};

const INITIAL_EVM: EvmWalletConnection = {
  connected: false,
  status: "disconnected",
  walletId: null,
  walletName: null,
  address: null,
  chainId: null,
  networkName: null,
  providerRdns: null,
  error: null,
};

export type AuthStatus = "loading" | "signed_out" | "authenticating" | "authenticated" | "expired" | "unavailable";
interface SessionData {
  user: { id: string; userId: string; email: string | null; provider: string | null };
  wallets: VerifiedWalletRecord[];
}
interface AuthState {
  status: AuthStatus;
  session: SessionData | null;
  message: string | null;
}
type AuthAction = (supabase: SupabaseClient) => Promise<{ error: { message: string } | null }>;

interface PublicAuthConfig {
  configured: boolean;
  url: string | null;
  publishableKey: string | null;
  missingVars: string[];
  databaseConfigured: boolean;
  walletConnectConfigured: boolean;
}

/**
 * Session state comes from the server (/api/auth/session verifies the JWT), not from the browser cookie, and is
 * refreshed whenever Supabase reports a sign-in, sign-out or failed token refresh.
 */
function useAuth() {
  const [supabaseReady, setSupabaseReady] = useState<boolean>(() => Boolean(getSupabase()));
  const [auth, setAuth] = useState<AuthState>(() =>
    getSupabase()
      ? { status: "loading", session: null, message: null }
      : { status: "loading", session: null, message: null }
  );
  const lastAuthedUserRef = useRef<string | null>(null);

  const ensureSupabaseConfigured = useCallback(async (): Promise<SupabaseClient | null> => {
    const existing = getSupabase();
    if (existing) {
      return existing;
    }
    const cfgRes = await apiRequest<PublicAuthConfig>("/api/auth/config");
    if ("data" in cfgRes && cfgRes.data.configured && cfgRes.data.url && cfgRes.data.publishableKey) {
      const initialized = initSupabase(cfgRes.data.url, cfgRes.data.publishableKey);
      if (initialized) {
        setSupabaseReady(true);
        return initialized;
      }
    }
    const missing = "data" in cfgRes ? cfgRes.data.missingVars : ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"];
    const dbMissing = "data" in cfgRes && !cfgRes.data.databaseConfigured ? ["DATABASE_URL"] : [];
    const allMissing = [...missing, ...dbMissing];
    const msg =
      allMissing.length > 0
        ? `Sign-in is not configured. Missing: ${allMissing.join(", ")}.`
        : "Sign-in is not configured.";
    setAuth({ status: "unavailable", session: null, message: msg });
    return null;
  }, []);

  const refresh = useCallback(async () => {
    const client = await ensureSupabaseConfigured();
    if (!client) return;
    const res = await apiRequest<SessionData>("/api/auth/session");
    if ("data" in res) {
      const nextUid = res.data.user.userId;
      if (lastAuthedUserRef.current && lastAuthedUserRef.current !== nextUid) {
        clearServerWorkspaceIdCache();
        purgeAuthenticatedLocalSessionData();
      }
      lastAuthedUserRef.current = nextUid;
      setAuth({ status: "authenticated", session: res.data, message: null });
      return;
    }
    setAuth((prev) => {
      if (res.error.code === "unauthorized") {
        if (prev.status === "authenticated" || lastAuthedUserRef.current) {
          lastAuthedUserRef.current = null;
          clearServerWorkspaceIdCache();
          purgeAuthenticatedLocalSessionData();
        }
        return prev.status === "authenticated"
          ? { status: "expired", session: null, message: "Session expired." }
          : { status: "signed_out", session: null, message: prev.status === "loading" ? null : prev.message };
      }
      return { status: "unavailable", session: null, message: res.error.message };
    });
  }, [ensureSupabaseConfigured]);

  // INITIAL_SESSION fires on subscribe, so the first server check needs no separate call.
  // If NEXT_PUBLIC_* env vars were not inlined at build time, bootstrap public auth config dynamically.
  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase || !supabaseReady) {
      let cancelled = false;
      void (async () => {
        const client = await ensureSupabaseConfigured();
        if (cancelled || !client) return;
      })();
      return () => {
        cancelled = true;
      };
    }
    const sub = supabase.auth.onAuthStateChange((event) => {
      if (["INITIAL_SESSION", "SIGNED_IN", "SIGNED_OUT", "USER_UPDATED"].includes(event)) void refresh();
    });
    return () => sub.data.subscription.unsubscribe();
  }, [ensureSupabaseConfigured, refresh, supabaseReady]);

  const attempt = useCallback(async (action: AuthAction, success?: string) => {
    const supabase = await ensureSupabaseConfigured();
    if (!supabase) return;
    setAuth((a) => ({ ...a, status: "authenticating", message: null }));
    const error = await action(supabase).then(
      (r) => r.error?.message,
      (e: unknown) => (e instanceof Error ? e.message : "Sign-in failed.")
    );
    if (error || success) setAuth((a) => ({ ...a, status: "signed_out", message: error ?? success ?? null }));
  }, [ensureSupabaseConfigured]);

  return {
    ...auth,
    refresh,
    signInWithEmail: (email: string) =>
      attempt(
        (s) => s.auth.signInWithOtp({ email, options: { emailRedirectTo: `${window.location.origin}/auth/callback` } }),
        "Check your email for the sign-in link."
      ),
    // Supabase Web3 (SIWE) only calls request(); the connected provider is reused instead of a second connection.
    signInWithEthereum: (wallet: EIP1193Provider) =>
      attempt((s) =>
        s.auth.signInWithWeb3({
          chain: "ethereum",
          wallet: wallet as unknown as EthereumWallet,
          statement: "Sign in to AXIOM. This authorizes no transaction.",
        })
      ),
    // Local scope revokes this device's refresh token, clears server wallet cookie, and clears cached wallet data locally.
    signOut: async () => {
      lastAuthedUserRef.current = null;
      clearServerWorkspaceIdCache();
      purgeAuthenticatedLocalSessionData();
      setAuth({ status: "signed_out", session: null, message: null });
      await Promise.allSettled([
        apiRequest("/api/auth/logout", {}),
        getSupabase()?.auth.signOut({ scope: "local" }),
      ]);
    },
  };
}

interface WalletContextValue {
  wallets: ConnectedWallet;
  auth: ReturnType<typeof useAuth> & { signInWithEvm: () => Promise<void> };
  hederaExtensions: DetectedHederaExtension[];
  evmProviders: DiscoveredEvmProvider[];
  walletConnectConfigured: boolean;
  isDiscoveringWallets: boolean;
  accountChangeNotice: string | null;
  dismissAccountChangeNotice: () => void;
  refreshWalletDiscovery: () => Promise<void>;
  connectHederaWithExtension: (
    extensionId: string,
    extensionName: string | undefined,
    network: HederaEnvironment
  ) => Promise<boolean>;
  connectHederaWithWalletConnect: (
    network: HederaEnvironment
  ) => Promise<boolean>;
  verifyHederaOwnership: (signal?: AbortSignal) => Promise<{
    verified: boolean;
    error?: string;
  }>;
  disconnectHedera: () => Promise<void>;
  connectEvmWithProvider: (providerKey: string) => Promise<boolean>;
  connectEvmWithWalletConnect: (
    targetEnv: UnichainEnvironment
  ) => Promise<boolean>;
  switchEvmToUnichain: (targetEnv: UnichainEnvironment) => Promise<boolean>;
  disconnectEvm: () => Promise<void>;
  clearHederaError: () => void;
  clearEvmError: () => void;
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [hedera, setHedera] = useState<HederaState>(INITIAL_HEDERA);
  const auth = useAuth();
  const refreshAuth = auth.refresh;
  const [evm, setEvm] = useState<EvmWalletConnection>(INITIAL_EVM);
  const [hederaExtensions, setHederaExtensions] = useState<
    DetectedHederaExtension[]
  >([]);
  const [evmProviders, setEvmProviders] = useState<DiscoveredEvmProvider[]>([]);
  const [isDiscoveringWallets, setIsDiscoveringWallets] = useState(true);
  const [accountChangeNotice, setAccountChangeNotice] = useState<string | null>(
    null
  );

  const activeEvmProviderRef = useRef<EIP1193Provider | null>(null);
  const previousHederaAccountRef = useRef<string | null>(null);
  const previousEvmAddressRef = useRef<string | null>(null);
  const authRef = useRef(auth);
  authRef.current = auth;

  const walletConnectConfigured = hasWalletConnectProjectId();

  const handleHederaAccountSwitch = useCallback(
    (nextAccountId: string | null, nextNetwork: HederaEnvironment | null) => {
      if (!nextAccountId) {
        setHedera(INITIAL_HEDERA);
        return;
      }
      const prev = previousHederaAccountRef.current;
      if (prev && prev !== nextAccountId) {
        setAccountChangeNotice(
          `Hedera account changed from ${prev} to ${nextAccountId}. Previous verification and account-bound authorizations were cleared.`
        );
        if (authRef.current.session?.user.provider === "hedera") {
          void authRef.current.signOut();
        }
      }
      previousHederaAccountRef.current = nextAccountId;
      setHedera((curr) => ({
        ...curr,
        connected: true,
        status: "connected",
        accountId: nextAccountId,
        network: nextNetwork ?? curr.network,
        error: null,
      }));
    },
    []
  );

  const handleHederaSessionDeleted = useCallback(() => {
    previousHederaAccountRef.current = null;
    setHedera(INITIAL_HEDERA);
    if (authRef.current.session?.user.provider === "hedera") {
      void authRef.current.signOut();
    }
  }, []);

  const bindEvmListeners = useCallback((provider: EIP1193Provider) => {
    activeEvmProviderRef.current = provider;
    if (!provider.on) return;

    const onAccountsChanged = (accountsRaw: unknown) => {
      const list = Array.isArray(accountsRaw) ? accountsRaw : [];
      const nextAddr = typeof list[0] === "string" ? list[0] : null;
      if (!nextAddr) {
        previousEvmAddressRef.current = null;
        setEvm(INITIAL_EVM);
        return;
      }
      const prev = previousEvmAddressRef.current;
      if (prev && prev.toLowerCase() !== nextAddr.toLowerCase()) {
        setAccountChangeNotice(
          `EVM account changed to ${nextAddr}. Unichain inspection and external funding binding were reset.`
        );
      }
      previousEvmAddressRef.current = nextAddr;
      setEvm((curr) => ({
        ...curr,
        connected: true,
        status: "connected",
        address: nextAddr,
        error: null,
      }));
    };

    const onChainChanged = (chainRaw: unknown) => {
      const nextChain = parseChainId(chainRaw);
      setEvm((curr) => ({
        ...curr,
        chainId: nextChain,
        networkName: getEvmChainLabel(nextChain),
        error: null,
      }));
    };

    const onDisconnect = () => {
      previousEvmAddressRef.current = null;
      activeEvmProviderRef.current = null;
      setEvm(INITIAL_EVM);
    };

    provider.on("accountsChanged", onAccountsChanged);
    provider.on("chainChanged", onChainChanged);
    provider.on("disconnect", onDisconnect);

    return () => {
      provider.removeListener?.("accountsChanged", onAccountsChanged);
      provider.removeListener?.("chainChanged", onChainChanged);
      provider.removeListener?.("disconnect", onDisconnect);
    };
  }, []);

  const refreshWalletDiscovery = useCallback(async () => {
    setIsDiscoveringWallets(true);
    try {
      const [extensions, evmList] = await Promise.all([
        detectHederaExtensions(),
        discoverEvmProviders(),
      ]);
      setHederaExtensions(extensions);
      setEvmProviders(evmList);
    } finally {
      setIsDiscoveringWallets(false);
    }
  }, []);

  // Passive discovery + session restoration on mount
  useEffect(() => {
    let cleanupEvmListeners: (() => void) | undefined;
    let cancelled = false;

    async function bootstrap() {
      setIsDiscoveringWallets(true);
      const [extensions, evmList] = await Promise.all([
        detectHederaExtensions(),
        discoverEvmProviders(),
      ]);

      if (cancelled) return;
      setHederaExtensions(extensions);
      setEvmProviders(evmList);

      const [restoredHedera, restoredEvm] = await Promise.all([
        restoreHederaSession("testnet", {
          onAccountsChanged: handleHederaAccountSwitch,
          onSessionDeleted: handleHederaSessionDeleted,
        }),
        restoreInjectedEvmSession(evmList),
      ]);

      if (cancelled) return;

      if (restoredHedera) {
        previousHederaAccountRef.current = restoredHedera.accountId;
        setHedera({
          connected: true,
          status: "connected",
          walletId: restoredHedera.walletId,
          walletName: restoredHedera.walletName,
          accountId: restoredHedera.accountId,
          network: restoredHedera.network,
          sessionTopic: restoredHedera.sessionTopic,
          extensionId: restoredHedera.extensionId,
          error: null,
        });
      }

      if (restoredEvm) {
        previousEvmAddressRef.current = restoredEvm.address;
        setEvm({
          connected: true,
          status: "connected",
          walletId: restoredEvm.walletId,
          walletName: restoredEvm.walletName,
          address: restoredEvm.address,
          chainId: restoredEvm.chainId,
          networkName: getEvmChainLabel(restoredEvm.chainId),
          providerRdns: restoredEvm.providerRdns,
          error: null,
        });
        cleanupEvmListeners = bindEvmListeners(restoredEvm.provider);
      }

      setIsDiscoveringWallets(false);
    }

    bootstrap();

    return () => {
      cancelled = true;
      cleanupEvmListeners?.();
    };
  }, [bindEvmListeners, handleHederaAccountSwitch, handleHederaSessionDeleted]);

  const connectHederaWithExtension = useCallback(
    async (
      extensionId: string,
      extensionName: string | undefined,
      network: HederaEnvironment
    ): Promise<boolean> => {
      setHedera((curr) => ({
        ...curr,
        status: "connecting",
        error: null,
      }));
      try {
        const outcome = await connectHederaExtension(
          extensionId,
          extensionName,
          network,
          {
            onAccountsChanged: handleHederaAccountSwitch,
            onSessionDeleted: handleHederaSessionDeleted,
          }
        );
        const prev = previousHederaAccountRef.current;
        if (prev && prev !== outcome.accountId) {
          setAccountChangeNotice(
            `Switched Hedera account from ${prev} to ${outcome.accountId}. Previous authorizations were cleared.`
          );
        }
        previousHederaAccountRef.current = outcome.accountId;
        setHedera({
          connected: true,
          status: "connected",
          walletId: outcome.walletId,
          walletName: outcome.walletName,
          accountId: outcome.accountId,
          network: outcome.network,
          sessionTopic: outcome.sessionTopic,
          extensionId: outcome.extensionId,
          error: null,
        });
        return true;
      } catch (err) {
        const rejected = isHederaUserRejectedError(err);
        setHedera((curr) => ({
          ...curr,
          connected: false,
          status: rejected ? "rejected" : "error",
          error: rejected
            ? "Connection request was rejected in your Hedera wallet."
            : err instanceof Error
              ? err.message
              : "Failed to connect Hedera wallet extension.",
        }));
        return false;
      }
    },
    [handleHederaAccountSwitch, handleHederaSessionDeleted]
  );

  const connectHederaWithWalletConnect = useCallback(
    async (network: HederaEnvironment): Promise<boolean> => {
      setHedera((curr) => ({
        ...curr,
        status: "connecting",
        error: null,
      }));
      try {
        const outcome = await connectHederaWalletConnect(network, {
          onAccountsChanged: handleHederaAccountSwitch,
          onSessionDeleted: handleHederaSessionDeleted,
        });
        const prev = previousHederaAccountRef.current;
        if (prev && prev !== outcome.accountId) {
          setAccountChangeNotice(
            `Switched Hedera account from ${prev} to ${outcome.accountId}. Previous authorizations were cleared.`
          );
        }
        previousHederaAccountRef.current = outcome.accountId;
        setHedera({
          connected: true,
          status: "connected",
          walletId: outcome.walletId,
          walletName: outcome.walletName,
          accountId: outcome.accountId,
          network: outcome.network,
          sessionTopic: outcome.sessionTopic,
          extensionId: outcome.extensionId,
          error: null,
        });
        return true;
      } catch (err) {
        const rejected = isHederaUserRejectedError(err);
        setHedera((curr) => ({
          ...curr,
          connected: false,
          status: rejected ? "rejected" : "error",
          error: rejected
            ? "WalletConnect pairing was cancelled or rejected."
            : err instanceof Error
              ? err.message
              : "Failed to connect via Hedera WalletConnect.",
        }));
        return false;
      }
    },
    [handleHederaAccountSwitch, handleHederaSessionDeleted]
  );

  const verifyHederaOwnership = useCallback(async (signal?: AbortSignal) => {
    if (!hedera.connected || !hedera.accountId || !hedera.network) {
      return { verified: false, error: "Connect a Hedera wallet first." };
    }
    const res = await verifyHederaOwnershipSignature(
      hedera.accountId,
      hedera.network,
      { extensionId: hedera.extensionId, signal }
    );
    if (res.verified) await refreshAuth();
    return res;
  }, [hedera.accountId, hedera.connected, hedera.extensionId, hedera.network, refreshAuth]);

  const disconnectHedera = useCallback(async () => {
    await disconnectHederaSession();
    previousHederaAccountRef.current = null;
    setHedera(INITIAL_HEDERA);
    if (authRef.current.session?.user.provider === "hedera") {
      await authRef.current.signOut();
    }
  }, []);

  const connectEvmWithProvider = useCallback(
    async (providerKey: string): Promise<boolean> => {
      const target = evmProviders.find((p) => p.key === providerKey);
      if (!target) {
        setEvm((curr) => ({
          ...curr,
          status: "error",
          error: "Selected EVM wallet provider is no longer available.",
        }));
        return false;
      }

      setEvm((curr) => ({ ...curr, status: "connecting", error: null }));
      try {
        const outcome = await connectEvmProvider(target);
        const prev = previousEvmAddressRef.current;
        if (prev && prev.toLowerCase() !== outcome.address.toLowerCase()) {
          setAccountChangeNotice(
            `EVM funding account changed to ${outcome.address}.`
          );
        }
        previousEvmAddressRef.current = outcome.address;
        bindEvmListeners(outcome.provider);
        setEvm({
          connected: true,
          status: "connected",
          walletId: outcome.walletId,
          walletName: outcome.walletName,
          address: outcome.address,
          chainId: outcome.chainId,
          networkName: getEvmChainLabel(outcome.chainId),
          providerRdns: outcome.providerRdns,
          error: null,
        });
        return true;
      } catch (err) {
        const rejected = isEvmUserRejectedError(err);
        setEvm((curr) => ({
          ...curr,
          connected: false,
          status: rejected ? "rejected" : "error",
          error: rejected
            ? "Wallet connection request was rejected in your EVM wallet."
            : err instanceof Error
              ? err.message
              : "Unable to connect EVM wallet.",
        }));
        return false;
      }
    },
    [bindEvmListeners, evmProviders]
  );

  const connectEvmWithWalletConnect = useCallback(
    async (targetEnv: UnichainEnvironment): Promise<boolean> => {
      setEvm((curr) => ({ ...curr, status: "connecting", error: null }));
      try {
        const outcome = await connectWalletConnectEvm(targetEnv);
        previousEvmAddressRef.current = outcome.address;
        bindEvmListeners(outcome.provider);
        setEvm({
          connected: true,
          status: "connected",
          walletId: outcome.walletId,
          walletName: outcome.walletName,
          address: outcome.address,
          chainId: outcome.chainId,
          networkName: getEvmChainLabel(outcome.chainId),
          providerRdns: outcome.providerRdns,
          error: null,
        });
        return true;
      } catch (err) {
        const rejected = isEvmUserRejectedError(err);
        setEvm((curr) => ({
          ...curr,
          connected: false,
          status: rejected ? "rejected" : "error",
          error: rejected
            ? "WalletConnect EVM pairing was rejected or closed."
            : err instanceof Error
              ? err.message
              : "Failed to connect via WalletConnect EVM.",
        }));
        return false;
      }
    },
    [bindEvmListeners]
  );

  const switchEvmToUnichain = useCallback(
    async (targetEnv: UnichainEnvironment): Promise<boolean> => {
      const provider = activeEvmProviderRef.current;
      if (!provider) {
        setEvm((curr) => ({
          ...curr,
          error: "Reconnect your EVM wallet to switch networks.",
        }));
        return false;
      }
      try {
        const nextChainId = await switchToUnichainNetwork(provider, targetEnv);
        setEvm((curr) => ({
          ...curr,
          chainId: nextChainId,
          networkName: getEvmChainLabel(nextChainId),
          error: null,
        }));
        return true;
      } catch (err) {
        const rejected = isEvmUserRejectedError(err);
        setEvm((curr) => ({
          ...curr,
          error: rejected
            ? "Network switch request was declined in your wallet."
            : err instanceof Error
              ? err.message
              : "Unable to switch to Unichain network.",
        }));
        return false;
      }
    },
    []
  );

  const disconnectEvm = useCallback(async () => {
    const provider = activeEvmProviderRef.current;
    if (provider?.disconnect) {
      try {
        await provider.disconnect();
      } catch {
        // Ignore provider-level disconnect errors
      }
    }
    activeEvmProviderRef.current = null;
    previousEvmAddressRef.current = null;
    setEvm(INITIAL_EVM);
  }, []);

  return (
    <WalletContext.Provider
      value={{
        wallets: {
          hedera: {
            ...hedera,
            verifiedOwnership: Boolean(
              hedera.network &&
              hedera.accountId &&
              auth.session?.wallets.some(
                (w) =>
                  w.network === `hedera-${hedera.network}` &&
                  w.accountId.trim() === hedera.accountId?.trim()
              )
            ),
          },
          evm,
        },
        auth: {
          ...auth,
          signInWithEvm: async () => {
            if (activeEvmProviderRef.current) await auth.signInWithEthereum(activeEvmProviderRef.current);
          },
        },
        hederaExtensions,
        evmProviders,
        walletConnectConfigured,
        isDiscoveringWallets,
        accountChangeNotice,
        dismissAccountChangeNotice: () => setAccountChangeNotice(null),
        refreshWalletDiscovery,
        connectHederaWithExtension,
        connectHederaWithWalletConnect,
        verifyHederaOwnership,
        disconnectHedera,
        connectEvmWithProvider,
        connectEvmWithWalletConnect,
        switchEvmToUnichain,
        disconnectEvm,
        clearHederaError: () =>
          setHedera((curr) => ({
            ...curr,
            status: curr.connected ? "connected" : "disconnected",
            error: null,
          })),
        clearEvmError: () =>
          setEvm((curr) => ({
            ...curr,
            status: curr.connected ? "connected" : "disconnected",
            error: null,
          })),
      }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useWallets(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error("useWallets must be used inside WalletProvider.");
  }
  return ctx;
}
