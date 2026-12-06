"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { RefreshCw, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
import { HederaLogo, UnichainLogo } from "@/components/icons/BrandMarks";
import {
  HashPackMark,
  KabilaMark,
  MetaMaskMark,
  WalletConnectMark,
} from "@/components/icons/WalletMarks";
import { AccountSummary } from "@/components/onboarding/AccountSummary";
import { OnboardingErrorState } from "@/components/onboarding/OnboardingErrorState";
import { WalletOption } from "@/components/onboarding/WalletOption";
import {
  getEvmChainLabel,
  getUnichainEnvFromChainId,
  HEDERA_NETWORKS,
} from "@/lib/networks";
import type { HederaEnvironment, UnichainEnvironment } from "@/types/onboarding";

interface WalletConnectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTab?: "hedera" | "evm";
  hederaOnly?: boolean;
  hederaEnvironment: HederaEnvironment;
  unichainEnvironment: UnichainEnvironment;
  onConnected?: (kind: "hedera" | "evm") => void;
}

export function WalletConnectionDialog({
  open,
  onOpenChange,
  defaultTab = "hedera",
  hederaOnly = false,
  hederaEnvironment,
  unichainEnvironment,
  onConnected,
}: WalletConnectionDialogProps) {
  const {
    wallets,
    hederaExtensions,
    evmProviders,
    walletConnectConfigured,
    isDiscoveringWallets,
    refreshWalletDiscovery,
    connectHederaWithExtension,
    connectHederaWithWalletConnect,
    disconnectHedera,
    connectEvmWithProvider,
    connectEvmWithWalletConnect,
    disconnectEvm,
    clearHederaError,
    clearEvmError,
  } = useWallets();

  const [tabOverride, setTabOverride] = useState<"hedera" | "evm" | null>(
    null
  );
  const [activeAttemptKey, setActiveAttemptKey] = useState<string | null>(null);
  const [lastHederaRetry, setLastHederaRetry] = useState<
    { kind: "wc" } | { kind: "ext"; id: string; name?: string }
  >({ kind: "wc" });
  const [lastEvmRetry, setLastEvmRetry] = useState<
    { kind: "wc" } | { kind: "provider"; key: string }
  >({ kind: "wc" });

  const tab = hederaOnly ? "hedera" : (tabOverride ?? defaultTab);
  // Radix Dialog locks body pointer-events & traps focus; suspend it while WalletConnect's external QR modal is active.
  const isExternalWcModalActive =
    activeAttemptKey === "hedera-wc" || activeAttemptKey === "evm-wc";

  const hashpackExt = hederaExtensions.find((ext) =>
    (ext.name ?? "").toLowerCase().includes("hashpack")
  );
  const kabilaExt = hederaExtensions.find((ext) =>
    (ext.name ?? "").toLowerCase().includes("kabila")
  );
  const otherHederaExts = hederaExtensions.filter(
    (ext) => ext.id !== hashpackExt?.id && ext.id !== kabilaExt?.id
  );

  const metamaskProvider = evmProviders.find((p) => p.id === "metamask");
  const otherEvmProviders = evmProviders.filter((p) => p.id !== "metamask");

  async function handleConnectHederaExt(id: string, name?: string) {
    setLastHederaRetry({ kind: "ext", id, name });
    setActiveAttemptKey(`hedera-${id}`);
    const ok = await connectHederaWithExtension(id, name, hederaEnvironment);
    setActiveAttemptKey(null);
    if (ok) onConnected?.("hedera");
  }

  async function handleConnectHederaWc() {
    setLastHederaRetry({ kind: "wc" });
    setActiveAttemptKey("hedera-wc");
    const ok = await connectHederaWithWalletConnect(hederaEnvironment);
    setActiveAttemptKey(null);
    if (ok) onConnected?.("hedera");
  }

  async function handleConnectEvm(key: string) {
    setLastEvmRetry({ kind: "provider", key });
    setActiveAttemptKey(`evm-${key}`);
    const ok = await connectEvmWithProvider(key);
    setActiveAttemptKey(null);
    if (ok) onConnected?.("evm");
  }

  async function handleConnectEvmWc() {
    setLastEvmRetry({ kind: "wc" });
    setActiveAttemptKey("evm-wc");
    const ok = await connectEvmWithWalletConnect(unichainEnvironment);
    setActiveAttemptKey(null);
    if (ok) onConnected?.("evm");
  }

  return (
    <Dialog.Root
      open={open && !isExternalWcModalActive}
      modal={!isExternalWcModalActive}
      onOpenChange={(next) => {
        if (isExternalWcModalActive) return;
        if (!next) setTabOverride(null);
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md" />
        <Dialog.Content
          data-lenis-prevent
          aria-describedby="wallet-dialog-desc"
          className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(94vw,40rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[6px] border border-white/15 bg-[#0B0E11]/95 p-5 text-white shadow-2xl backdrop-blur-xl sm:p-6"
        >
          <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-3.5">
            <div>
              <Dialog.Title className="font-graphik text-xl text-white">
                Connect Wallet
              </Dialog.Title>
              <Dialog.Description
                id="wallet-dialog-desc"
                className="mt-1 text-xs text-[var(--axiom-ink-secondary)]"
              >
                Organized by network compatibility. Hedera settlement vs
                optional Unichain sourcing.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close wallet connection dialog"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[3px] border border-white/15 bg-black/60 text-white/70 hover:border-[#AFDDFF]/60 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          <Tabs.Root
            value={tab}
            onValueChange={(v) => setTabOverride(v as "hedera" | "evm")}
            className="mt-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              {!hederaOnly ? (
                <Tabs.List
                  aria-label="Wallet network compatibility"
                  className="grid w-full grid-cols-2 gap-2 sm:w-auto"
                >
                  <Tabs.Trigger
                    value="hedera"
                    className={`inline-flex min-h-[38px] items-center justify-center gap-2 rounded-[3px] border px-3.5 font-manrope text-xs font-medium transition-colors ${
                      tab === "hedera"
                        ? "border-[#AFDDFF] bg-[#AFDDFF] text-black"
                        : "border-white/15 bg-black/50 text-white/75 hover:text-white"
                    }`}
                  >
                    Hedera Wallets
                  </Tabs.Trigger>
                  <Tabs.Trigger
                    value="evm"
                    className={`inline-flex min-h-[38px] items-center justify-center gap-2 rounded-[3px] border px-3.5 font-manrope text-xs font-medium transition-colors ${
                      tab === "evm"
                        ? "border-[#AFDDFF] bg-[#AFDDFF] text-black"
                        : "border-white/15 bg-black/50 text-white/75 hover:text-white"
                    }`}
                  >
                    EVM / Unichain
                  </Tabs.Trigger>
                </Tabs.List>
              ) : (
                <span className="font-manrope text-xs font-medium text-white/80">
                  Hedera Wallets
                </span>
              )}

              <button
                type="button"
                onClick={refreshWalletDiscovery}
                disabled={isDiscoveringWallets}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/50 px-3 font-manrope text-[11px] text-white/75 hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${isDiscoveringWallets ? "animate-spin" : ""}`}
                />
                Rescan
              </button>
            </div>

            <Tabs.Content value="hedera" className="mt-4 space-y-2.5">
              <div className="flex items-center justify-between rounded-[4px] border border-white/10 bg-black/40 px-3 py-2 text-xs">
                <HederaLogo className="h-4 w-auto text-white" />
                <span className="font-mono-tabular text-[11px] text-[#AFDDFF]">
                  {HEDERA_NETWORKS[hederaEnvironment].name}
                </span>
              </div>

              {wallets.hedera.connected && wallets.hedera.accountId && (
                <AccountSummary
                  title="HEDERA ACCOUNT"
                  accountIdentifier={wallets.hedera.accountId}
                  walletName={wallets.hedera.walletName ?? "Hedera Wallet"}
                  networkName={
                    HEDERA_NETWORKS[wallets.hedera.network ?? hederaEnvironment]
                      .name
                  }
                  environment={wallets.hedera.network ?? hederaEnvironment}
                  status={wallets.hedera.status}
                  verified={wallets.hedera.verifiedOwnership}
                  networkMismatch={
                    Boolean(wallets.hedera.network) &&
                    wallets.hedera.network !== hederaEnvironment
                  }
                  onDisconnect={disconnectHedera}
                />
              )}

              {wallets.hedera.error && (
                <OnboardingErrorState
                  title={
                    wallets.hedera.status === "rejected"
                      ? "Connection declined"
                      : "Connection error"
                  }
                  message={wallets.hedera.error}
                  onRetry={() =>
                    lastHederaRetry.kind === "ext"
                      ? handleConnectHederaExt(
                          lastHederaRetry.id,
                          lastHederaRetry.name
                        )
                      : handleConnectHederaWc()
                  }
                  retryLabel="Retry"
                  onDismiss={clearHederaError}
                />
              )}

              {!walletConnectConfigured && (
                <div className="flex items-center gap-2.5 rounded-[4px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-3 py-2.5 text-xs">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
                  <span className="text-white/85">
                    Set{" "}
                    <code className="font-mono-tabular text-[var(--axiom-warn)]">
                      NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID
                    </code>{" "}
                    for Hedera WalletConnect pairing.
                  </span>
                </div>
              )}

              <WalletOption
                name="HashPack"
                networkTag="Hedera"
                description={
                  hashpackExt
                    ? "Browser extension detected"
                    : "Browser extension or WalletConnect"
                }
                icon={<HashPackMark className="h-6 w-6" />}
                statusLabel={
                  hashpackExt
                    ? "DETECTED"
                    : walletConnectConfigured
                      ? "WALLETCONNECT"
                      : "NOT INSTALLED"
                }
                available={Boolean(hashpackExt) || walletConnectConfigured}
                connecting={
                  wallets.hedera.status === "connecting" &&
                  (activeAttemptKey === `hedera-${hashpackExt?.id}` ||
                    activeAttemptKey === "hedera-wc")
                }
                onConnect={() =>
                  hashpackExt
                    ? handleConnectHederaExt(hashpackExt.id, hashpackExt.name)
                    : handleConnectHederaWc()
                }
                installUrl="https://www.hashpack.app/download"
                installLabel="Get HashPack"
              />

              <WalletOption
                name="Kabila Wallet"
                networkTag="Hedera"
                description="HIP-820 browser extension"
                icon={<KabilaMark className="h-6 w-6" />}
                statusLabel={kabilaExt ? "DETECTED" : "NOT INSTALLED"}
                available={Boolean(kabilaExt)}
                connecting={
                  wallets.hedera.status === "connecting" &&
                  activeAttemptKey === `hedera-${kabilaExt?.id}`
                }
                onConnect={
                  kabilaExt
                    ? () => handleConnectHederaExt(kabilaExt.id, kabilaExt.name)
                    : undefined
                }
                installUrl="https://www.kabila.app/wallet"
                installLabel="Get Kabila"
              />

              {otherHederaExts.map((ext) => (
                <WalletOption
                  key={ext.id}
                  name={ext.name}
                  networkTag="Hedera"
                  description="Detected extension"
                  icon={
                    ext.icon ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={ext.icon}
                        alt={ext.name}
                        className="h-6 w-6 rounded object-contain"
                      />
                    ) : (
                      <WalletConnectMark className="h-6 w-6" />
                    )
                  }
                  statusLabel="DETECTED"
                  available={ext.available && walletConnectConfigured}
                  connecting={
                    wallets.hedera.status === "connecting" &&
                    activeAttemptKey === `hedera-${ext.id}`
                  }
                  onConnect={() => handleConnectHederaExt(ext.id, ext.name)}
                />
              ))}

              <WalletOption
                name="WalletConnect (Hedera)"
                networkTag="HIP-820"
                description="QR & mobile wallet pairing"
                icon={<WalletConnectMark className="h-6 w-6" />}
                statusLabel={
                  walletConnectConfigured ? "READY" : "NEEDS PROJECT ID"
                }
                available={walletConnectConfigured}
                connecting={
                  wallets.hedera.status === "connecting" &&
                  activeAttemptKey === "hedera-wc"
                }
                onConnect={handleConnectHederaWc}
              />
            </Tabs.Content>

            <Tabs.Content value="evm" className="mt-4 space-y-2.5">
              <div className="flex items-center justify-between rounded-[4px] border border-white/10 bg-black/40 px-3 py-2 text-xs">
                <UnichainLogo className="h-4 w-auto text-white" />
                <span className="font-mono-tabular text-[11px] text-[#AFDDFF]">
                  Optional sourcing only · Not Hedera
                </span>
              </div>

              {wallets.evm.connected && wallets.evm.address && (
                <AccountSummary
                  title="EVM ACCOUNT"
                  accountIdentifier={wallets.evm.address}
                  walletName={wallets.evm.walletName ?? "EVM Wallet"}
                  networkName={getEvmChainLabel(wallets.evm.chainId)}
                  environment={
                    wallets.evm.chainId === 130 ? "mainnet" : "testnet"
                  }
                  status={wallets.evm.status}
                  networkMismatch={
                    getUnichainEnvFromChainId(wallets.evm.chainId) !==
                    unichainEnvironment
                  }
                  onDisconnect={disconnectEvm}
                />
              )}

              {wallets.evm.error && (
                <OnboardingErrorState
                  title={
                    wallets.evm.status === "rejected"
                      ? "Connection rejected"
                      : "EVM wallet error"
                  }
                  message={wallets.evm.error}
                  onRetry={() =>
                    lastEvmRetry.kind === "provider"
                      ? handleConnectEvm(lastEvmRetry.key)
                      : metamaskProvider
                        ? handleConnectEvm(metamaskProvider.key)
                        : handleConnectEvmWc()
                  }
                  onDismiss={clearEvmError}
                />
              )}

              <WalletOption
                name="MetaMask"
                networkTag="EIP-6963"
                description="EVM browser wallet for Unichain"
                icon={<MetaMaskMark className="h-6 w-6" />}
                statusLabel={metamaskProvider ? "DETECTED" : "NOT INSTALLED"}
                available={Boolean(metamaskProvider)}
                connecting={
                  wallets.evm.status === "connecting" &&
                  activeAttemptKey === `evm-${metamaskProvider?.key}`
                }
                onConnect={
                  metamaskProvider
                    ? () => handleConnectEvm(metamaskProvider.key)
                    : undefined
                }
                installUrl="https://metamask.io/download/"
                installLabel="Get MetaMask"
              />

              {otherEvmProviders.map((prov) => (
                <WalletOption
                  key={prov.key}
                  name={prov.name}
                  networkTag="EIP-6963"
                  description="Detected EVM extension"
                  icon={
                    prov.iconDataUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={prov.iconDataUrl}
                        alt={prov.name}
                        className="h-6 w-6 rounded object-contain"
                      />
                    ) : (
                      <MetaMaskMark className="h-6 w-6" />
                    )
                  }
                  statusLabel="DETECTED"
                  available
                  connecting={
                    wallets.evm.status === "connecting" &&
                    activeAttemptKey === `evm-${prov.key}`
                  }
                  onConnect={() => handleConnectEvm(prov.key)}
                />
              ))}

              <WalletOption
                name="WalletConnect (EVM)"
                networkTag="Unichain"
                description="QR & mobile EVM pairing"
                icon={<WalletConnectMark className="h-6 w-6" />}
                statusLabel={
                  walletConnectConfigured ? "READY" : "NEEDS PROJECT ID"
                }
                available={walletConnectConfigured}
                connecting={
                  wallets.evm.status === "connecting" &&
                  activeAttemptKey === "evm-wc"
                }
                onConnect={handleConnectEvmWc}
              />
            </Tabs.Content>
          </Tabs.Root>

          <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3 text-[11px] text-[var(--axiom-ink-secondary)]">
            <span className="inline-flex items-center gap-1.5 font-mono-tabular">
              <ShieldCheck className="h-3.5 w-3.5 text-[#AFDDFF]" />
              Zero keys or token approvals
            </span>
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-[3px] border border-white/15 bg-black/60 px-3 py-1 font-manrope text-xs text-white hover:border-[#AFDDFF]/60"
              >
                Done
              </button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
