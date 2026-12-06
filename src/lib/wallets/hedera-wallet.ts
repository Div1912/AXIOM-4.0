import type DAppConnectorType from "@hashgraph/hedera-wallet-connect/dist/lib/dapp";
import type { SessionTypes } from "@walletconnect/types";
import { apiRequest } from "@/lib/supabase";
import type { HederaEnvironment, HederaWalletId } from "@/types/onboarding";

export interface DetectedHederaExtension {
  id: string;
  name: string;
  icon?: string;
  url?: string;
  available: boolean;
  availableInIframe: boolean;
}

export interface HederaConnectionOutcome {
  accountId: string;
  network: HederaEnvironment;
  sessionTopic: string;
  extensionId: string | null;
  walletId: HederaWalletId;
  walletName: string;
}

export interface HederaConnectorListeners {
  onAccountsChanged?: (accountId: string | null, network: HederaEnvironment | null) => void;
  onSessionDeleted?: () => void;
}

let activeConnector: DAppConnectorType | null = null;
let activeConnectorNetwork: HederaEnvironment | null = null;
let pendingInitPromise: Promise<DAppConnectorType> | null = null;
let pendingInitNetwork: HederaEnvironment | null = null;
let listenersBound = false;

export function getWalletConnectProjectId(): string {
  return (process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "").trim();
}

export function hasWalletConnectProjectId(): boolean {
  return getWalletConnectProjectId().length > 0;
}

function getDAppMetadata() {
  const origin =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://axiom.treasury.local";
  return {
    name: "AXIOM 4.0",
    description:
      "Predictive and Adaptive Cross-Chain Financial Intelligence — Treasury Onboarding",
    url: origin,
    icons: [`${origin}/icon.svg`],
  };
}

export function isHederaUserRejectedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes("reject") ||
    msg.includes("denied") ||
    msg.includes("cancel") ||
    msg.includes("closed") ||
    msg.includes("user closed")
  );
}

export async function detectHederaExtensions(): Promise<DetectedHederaExtension[]> {
  if (typeof window === "undefined") return [];
  try {
    const shared = await import("@hashgraph/hedera-wallet-connect");
    const found: DetectedHederaExtension[] = [];
    const seen = new Set<string>();

    shared.findExtensions((metadata, isIframe) => {
      if (!metadata?.id || seen.has(metadata.id)) return;
      seen.add(metadata.id);
      found.push({
        id: metadata.id,
        name: metadata.name ?? "Hedera Browser Extension",
        icon: metadata.icon,
        url: metadata.url,
        available: true,
        availableInIframe: isIframe,
      });
    });

    shared.extensionQuery();

    await new Promise((resolve) => setTimeout(resolve, 420));
    return found;
  } catch {
    return [];
  }
}

function parseSessionAccount(
  session: SessionTypes.Struct | undefined,
  fallbackNetwork: HederaEnvironment
): { accountId: string; network: HederaEnvironment } | null {
  const accounts = session?.namespaces?.hedera?.accounts ?? [];
  if (accounts.length === 0) return null;
  // HIP-30 CAIP-10 format: hedera:<network>:<accountId>
  const first = accounts[0];
  const parts = first.split(":");
  if (parts.length < 3) return null;
  const netStr = parts[1];
  const accountId = parts[2];
  const network: HederaEnvironment =
    netStr === "mainnet"
      ? "mainnet"
      : netStr === "testnet"
        ? "testnet"
        : fallbackNetwork;
  return { accountId, network };
}

function inferWalletIdentity(
  session: SessionTypes.Struct | undefined,
  extensionName?: string
): { walletId: HederaWalletId; walletName: string } {
  const peerName = (
    extensionName ||
    session?.peer?.metadata?.name ||
    "Hedera Wallet"
  ).trim();
  const lower = peerName.toLowerCase();
  if (lower.includes("hashpack")) {
    return { walletId: "hashpack", walletName: "HashPack" };
  }
  if (lower.includes("kabila")) {
    return { walletId: "kabila", walletName: "Kabila Wallet" };
  }
  if (extensionName) {
    return { walletId: "hedera-extension", walletName: peerName };
  }
  return { walletId: "hedera-walletconnect", walletName: peerName };
}

function bindConnectorListeners(
  connector: DAppConnectorType,
  network: HederaEnvironment,
  listeners?: HederaConnectorListeners
) {
  if (!listeners || listenersBound || !connector.walletConnectClient) return;
  const client = connector.walletConnectClient;
  client.on("session_update", () => {
    const sessions = client.session.getAll();
    const parsed = parseSessionAccount(sessions[0], network);
    listeners.onAccountsChanged?.(
      parsed?.accountId ?? null,
      parsed?.network ?? null
    );
  });
  client.on("session_event", () => {
    const sessions = client.session.getAll();
    const parsed = parseSessionAccount(sessions[0], network);
    listeners.onAccountsChanged?.(
      parsed?.accountId ?? null,
      parsed?.network ?? null
    );
  });
  client.on("session_delete", () => {
    listeners.onSessionDeleted?.();
  });
  listenersBound = true;
}

async function getOrInitConnector(
  network: HederaEnvironment,
  listeners?: HederaConnectorListeners
): Promise<DAppConnectorType> {
  const projectId = getWalletConnectProjectId();
  if (!projectId) {
    throw new Error(
      "NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is not configured. Hedera WalletConnect / HashPack pairing requires a WalletConnect Cloud Project ID."
    );
  }

  if (activeConnector && activeConnectorNetwork === network) {
    bindConnectorListeners(activeConnector, network, listeners);
    return activeConnector;
  }

  if (pendingInitPromise && pendingInitNetwork === network) {
    const connector = await pendingInitPromise;
    bindConnectorListeners(connector, network, listeners);
    return connector;
  }

  if (activeConnector && activeConnectorNetwork !== network) {
    try {
      await activeConnector.disconnectAll();
    } catch {
      // Ignore disconnect errors when switching network connectors
    }
    activeConnector = null;
    activeConnectorNetwork = null;
    listenersBound = false;
  }

  pendingInitNetwork = network;
  pendingInitPromise = (async () => {
    const [
      { DAppConnector, HederaChainId, HederaJsonRpcMethod, HederaSessionEvent },
      { LedgerId },
    ] = await Promise.all([
      import("@hashgraph/hedera-wallet-connect"),
      import("@hiero-ledger/sdk"),
    ]);

    const ledgerId =
      network === "mainnet" ? LedgerId.MAINNET : LedgerId.TESTNET;

    const chainId =
      network === "mainnet" ? HederaChainId.Mainnet : HederaChainId.Testnet;

    const connector = new DAppConnector(
      getDAppMetadata(),
      ledgerId,
      projectId,
      [HederaJsonRpcMethod.GetNodeAddresses, HederaJsonRpcMethod.SignMessage, HederaJsonRpcMethod.SignTransaction],
      [HederaSessionEvent.ChainChanged, HederaSessionEvent.AccountsChanged],
      [chainId],
      "error"
    );

    await connector.init({ logger: "error" });

    if (!connector.walletConnectClient) {
      throw new Error(
        "Unable to initialize WalletConnect client for Hedera. Check your Project ID and network connectivity."
      );
    }

    activeConnector = connector;
    activeConnectorNetwork = network;
    return connector;
  })();

  try {
    const connector = await pendingInitPromise;
    bindConnectorListeners(connector, network, listeners);
    return connector;
  } finally {
    pendingInitPromise = null;
    pendingInitNetwork = null;
  }
}

export async function restoreHederaSession(
  network: HederaEnvironment,
  listeners?: HederaConnectorListeners
): Promise<HederaConnectionOutcome | null> {
  if (typeof window === "undefined" || !hasWalletConnectProjectId()) {
    return null;
  }
  try {
    const connector = await getOrInitConnector(network, listeners);
    const sessions = connector.walletConnectClient?.session.getAll() ?? [];
    if (sessions.length === 0 || connector.signers.length === 0) {
      return null;
    }
    const session = sessions[0];
    const parsed = parseSessionAccount(session, network);
    if (!parsed) return null;
    const identity = inferWalletIdentity(session);
    return {
      accountId: parsed.accountId,
      network: parsed.network,
      sessionTopic: session.topic,
      extensionId:
        typeof session.sessionProperties?.extensionId === "string"
          ? session.sessionProperties.extensionId
          : null,
      ...identity,
    };
  } catch {
    return null;
  }
}

export async function connectHederaExtension(
  extensionId: string,
  extensionName: string | undefined,
  network: HederaEnvironment,
  listeners?: HederaConnectorListeners
): Promise<HederaConnectionOutcome> {
  const connector = await getOrInitConnector(network, listeners);
  const session = await connector.connectExtension(extensionId);
  const parsed = parseSessionAccount(session, network);
  if (!parsed) {
    throw new Error(
      "Hedera wallet session connected without a valid HIP-30 account identifier."
    );
  }
  const identity = inferWalletIdentity(session, extensionName);
  return {
    accountId: parsed.accountId,
    network: parsed.network,
    sessionTopic: session.topic,
    extensionId,
    ...identity,
  };
}

export async function connectHederaWalletConnect(
  network: HederaEnvironment,
  listeners?: HederaConnectorListeners
): Promise<HederaConnectionOutcome> {
  const connector = await getOrInitConnector(network, listeners);

  let settled = false;
  let hasOpenedModal = false;
  let unsubscribeModal: (() => void) | undefined;

  const modalClosedRejection = new Promise<never>((_, reject) => {
    unsubscribeModal = connector.walletConnectModal.subscribeModal((state) => {
      if (state.open) {
        hasOpenedModal = true;
        return;
      }
      if (hasOpenedModal && !settled) {
        settled = true;
        reject(new Error("User rejected pairing"));
      }
    });
  });

  const connectPromise = connector.connect((uri) => {
    void connector.walletConnectModal.openModal({ uri });
  });
  // Prevent unhandled rejections if the user closes the modal while approval() is still pending.
  connectPromise.catch(() => {});

  let session: SessionTypes.Struct;
  try {
    session = await Promise.race([connectPromise, modalClosedRejection]);
    settled = true;
  } finally {
    unsubscribeModal?.();
    connector.walletConnectModal.closeModal();
  }

  const parsed = parseSessionAccount(session, network);
  if (!parsed) {
    throw new Error(
      "WalletConnect pairing completed without a Hedera account namespace."
    );
  }
  const identity = inferWalletIdentity(session);
  return {
    accountId: parsed.accountId,
    network: parsed.network,
    sessionTopic: session.topic,
    extensionId: null,
    ...identity,
  };
}

const SIGN_MESSAGE_TIMEOUT_MS = 45_000;

function raceWithTimeoutAndAbort<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Signature request was cancelled."));
      return;
    }
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("Signature request was cancelled."));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      reject(
        new Error(
          "Wallet signature request timed out. Open HashPack to check for pending prompts, or disconnect and reconnect."
        )
      );
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/** Signs a server-issued challenge; the server verifies it against the account key on the Mirror Node. */
export async function verifyHederaOwnershipSignature(
  accountId: string,
  network: HederaEnvironment,
  options?: { extensionId?: string | null; signal?: AbortSignal; timeoutMs?: number }
): Promise<{ verified: boolean; error?: string }> {
  if (!activeConnector || !activeConnector.walletConnectClient) {
    return {
      verified: false,
      error: "No active Hedera WalletConnect session found.",
    };
  }
  const hasSigner = activeConnector.signers.some(
    (s) => s.getAccountId()?.toString() === accountId.trim()
  );
  if (!hasSigner || activeConnector.walletConnectClient.session.getAll().length === 0) {
    return {
      verified: false,
      error: "Hedera wallet session is no longer active. Click Disconnect and reconnect HashPack.",
    };
  }
  try {
    const challenge = await apiRequest<{ id: string; message: string; challengeToken?: string }>("/api/wallets/challenge", {
      network: `hedera-${network}`,
      accountId,
    });
    if (options?.signal?.aborted) {
      return { verified: false, error: "Verification request cancelled." };
    }
    if ("error" in challenge) return { verified: false, error: challenge.error.message };
    if (typeof window !== "undefined" && options?.extensionId) {
      window.postMessage({ type: `hedera-extension-open-${options.extensionId}` }, "*");
    }
    const signPromise = activeConnector.signMessage({
      signerAccountId: `hedera:${network}:${accountId}`,
      message: challenge.data.message,
    });
    // Prevent unhandled rejection warnings if timeout/cancel wins the race before WC settles later.
    signPromise.catch(() => {});
    const res = await raceWithTimeoutAndAbort(
      signPromise,
      options?.timeoutMs ?? SIGN_MESSAGE_TIMEOUT_MS,
      options?.signal
    );
    const { base64StringToSignatureMap } = await import("@hashgraph/hedera-wallet-connect");
    const rawSignatureMap =
      (res as { result?: { signatureMap?: string }; signatureMap?: string })?.result?.signatureMap ??
      (res as { signatureMap?: string })?.signatureMap;
    if (!rawSignatureMap) {
      return { verified: false, error: "Wallet returned no signature payload." };
    }
    const pair = base64StringToSignatureMap(rawSignatureMap).sigPair[0];
    const signature = pair?.ed25519 ?? pair?.ECDSASecp256k1;
    if (!signature) return { verified: false, error: "Wallet returned no supported signature." };
    const verified = await apiRequest("/api/wallets/verify", {
      challengeId: challenge.data.id,
      signature: Array.from(signature, (b) => b.toString(16).padStart(2, "0")).join(""),
      ...(challenge.data.challengeToken ? { challengeToken: challenge.data.challengeToken } : {}),
    });
    return "error" in verified ? { verified: false, error: verified.error.message } : { verified: true };
  } catch (err) {
    return {
      verified: false,
      error: isHederaUserRejectedError(err)
        ? "Signature request was declined in your wallet. Read-only inspection remains available."
        : err instanceof Error
          ? err.message
          : "Unable to verify ownership signature.",
    };
  }
}

/**
 * Signs AXIOM-prepared transaction bytes in the connected wallet without submitting them. The server checks the signed
 * copy against the authorized intent and the account key before it submits; nothing here can change the transaction.
 */
export async function signHederaTransaction(accountId: string, network: HederaEnvironment, unsignedBase64: string): Promise<string> {
  if (!activeConnector?.walletConnectClient) throw new Error("No active Hedera WalletConnect session found.");
  const { Transaction } = await import("@hiero-ledger/sdk");
  const bytes = Uint8Array.from(atob(unsignedBase64), (c) => c.charCodeAt(0));
  const signed = await activeConnector.signTransaction({ signerAccountId: `hedera:${network}:${accountId}`, transactionBody: Transaction.fromBytes(bytes) });
  if (!(signed instanceof Transaction)) throw new Error("Wallet returned no signed transaction.");
  return btoa(String.fromCharCode(...signed.toBytes()));
}

export async function disconnectHederaSession(): Promise<void> {
  pendingInitPromise = null;
  pendingInitNetwork = null;
  if (!activeConnector) return;
  try {
    await activeConnector.disconnectAll();
  } catch {
    // Ignore errors when no active session/pairing remains
  } finally {
    activeConnector = null;
    activeConnectorNetwork = null;
    listenersBound = false;
  }
}
