"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Tabs from "@radix-ui/react-tabs";
import { RefreshCw, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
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
  hederaEnvironment: HederaEnvironment;
  unichainEnvironment: UnichainEnvironment;
  onConnected?: (kind: "hedera" | "evm") => void;
}

export function WalletConnectionDialog({
  open,
  onOpenChange,
  defaultTab = "hedera",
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

  const [tab, setTab] = useState<"hedera" | "evm">(defaultTab);
  const [activeAttemptKey, setActiveAttemptKey] = useState<string | null>(null);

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
    setActiveAttemptKey(`hedera-${id}`);
    const ok = await connectHederaWithExtension(id, name, hederaEnvironment);
    setActiveAttemptKey(null);
    if (ok) {
      onConnected?.("hedera");
    }
  }

  async function handleConnectHederaWc() {
    setActiveAttemptKey("hedera-wc");
    const ok = await connectHederaWithWalletConnect(hederaEnvironment);
    setActiveAttemptKey(null);
    if (ok) {
      onConnected?.("hedera");
    }
  }

  async function handleConnectEvm(key: string) {
    setActiveAttemptKey(`evm-${key}`);
    const ok = await connectEvmWithProvider(key);
    setActiveAttemptKey(null);
    if (ok) {
      onConnected?.("evm");
    }
  }

  async function handleConnectEvmWc() {
    setActiveAttemptKey("evm-wc");
    const ok = await connectEvmWithWalletConnect(unichainEnvironment);
    setActiveAttemptKey(null);
    if (ok) {
      onConnected?.("evm");
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setTab(defaultTab);
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md" />
        <Dialog.Content
          data-lenis-prevent
          aria-describedby="wallet-dialog-desc"
          className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[min(94vw,42rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[6px] border border-white/15 bg-[#0D0F10]/92 p-5 text-white shadow-2xl backdrop-blur-xl sm:p-6"
        >
          <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
            <div>
              <span className="font-manrope text-[11px] tracking-[0.06em] text-[#AFDDFF]">
                [ WALLET_GATEWAY // NETWORK_SCOPED ]
              </span>
              <Dialog.Title className="mt-1 font-graphik text-xl text-white">
                Connect Treasury Wallet
              </Dialog.Title>
              <Dialog.Description
                id="wallet-dialog-desc"
                className="mt-1 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]"
              >
                Wallets are organized strictly by native network compatibility.
                Hedera settlement requires a Hedera-compatible wallet; EVM
                wallets apply only to optional Unichain capital sourcing.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close wallet connection dialog"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[3px] border border-white/15 bg-black/60 text-white/70 transition-colors hover:border-[#AFDDFF]/60 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          <Tabs.Root
            value={tab}
            onValueChange={(v) => setTab(v as "hedera" | "evm")}
            className="mt-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Tabs.List
                aria-label="Wallet network compatibility"
                className="grid w-full grid-cols-2 gap-2 sm:w-auto"
              >
                <Tabs.Trigger
                  value="hedera"
                  className={`min-h-[38px] rounded-[3px] border px-4 font-manrope text-xs font-medium transition-colors ${
                    tab === "hedera"
                      ? "border-[#AFDDFF] bg-[#AFDDFF] text-black"
                      : "border-white/15 bg-black/50 text-white/75 hover:text-white"
                  }`}
                >
                  Hedera Native Wallets
                </Tabs.Trigger>
                <Tabs.Trigger
                  value="evm"
                  className={`min-h-[38px] rounded-[3px] border px-4 font-manrope text-xs font-medium transition-colors ${
                    tab === "evm"
                      ? "border-[#AFDDFF] bg-[#AFDDFF] text-black"
                      : "border-white/15 bg-black/50 text-white/75 hover:text-white"
                  }`}
                >
                  EVM / Unichain Wallets
                </Tabs.Trigger>
              </Tabs.List>

              <button
                type="button"
                onClick={refreshWalletDiscovery}
                disabled={isDiscoveringWallets}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/50 px-3 font-manrope text-[11px] text-white/75 transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${isDiscoveringWallets ? "animate-spin" : ""}`}
                />
                RESCAN_PROVIDERS
              </button>
            </div>

            {/* TAB 1: HEDERA NATIVE WALLETS */}
            <Tabs.Content value="hedera" className="mt-4 space-y-3">
              {wallets.hedera.connected && wallets.hedera.accountId && (
                <AccountSummary
                  title="CONNECTED HEDERA ACCOUNT"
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
                      ? "Hedera wallet connection declined"
                      : "Hedera wallet connection error"
                  }
                  message={wallets.hedera.error}
                  onRetry={handleConnectHederaWc}
                  retryLabel="Retry WalletConnect"
                  onDismiss={clearHederaError}
                />
              )}

              {!walletConnectConfigured && (
                <div className="flex items-start gap-2.5 rounded-[4px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] p-3 text-xs">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
                  <div>
                    <span className="font-mono-tabular font-semibold text-[var(--axiom-warn)]">
                      NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID missing
                    </span>
                    <p className="mt-1 leading-relaxed text-white/75">
                      Official Hedera WalletConnect (`@hashgraph/hedera-wallet-connect`)
                      and HashPack extension pairing require a WalletConnect Cloud
                      Project ID in your environment configuration. Configure{" "}
                      <code className="font-mono-tabular text-white">
                        NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID
                      </code>{" "}
                      or explore Demo Mode from Step 01.
                    </p>
                  </div>
                </div>
              )}

              <WalletOption
                name="HashPack"
                networkTag="HIP-820 / Hedera"
                description={
                  hashpackExt
                    ? "Detected HashPack browser extension via Hedera extension messaging."
                    : "Primary Hedera ecosystem wallet. Pair via browser extension or WalletConnect."
                }
                icon={<HashPackMark className="h-6 w-6" />}
                statusLabel={
                  hashpackExt
                    ? "EXTENSION DETECTED"
                    : walletConnectConfigured
                      ? "VIA WALLETCONNECT"
                      : "NOT DETECTED"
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
                networkTag="HIP-820 / Hedera"
                description={
                  kabilaExt
                    ? "Detected Kabila browser extension on this browser."
                    : "Hedera native wallet supporting HIP-820 / WalletConnect v2."
                }
                icon={<KabilaMark className="h-6 w-6" />}
                statusLabel={
                  kabilaExt ? "EXTENSION DETECTED" : "NOT INSTALLED"
                }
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
                installLabel="Install Kabila"
              />

              {otherHederaExts.map((ext) => (
                <WalletOption
                  key={ext.id}
                  name={ext.name}
                  networkTag="Hedera Extension"
                  description="Detected Hedera-compatible browser extension."
                  icon={<WalletConnectMark className="h-6 w-6" />}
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
                name="Hedera WalletConnect (QR / Mobile)"
                networkTag={HEDERA_NETWORKS[hederaEnvironment].chainId}
                description="Connect any HIP-820 / WalletConnect v2 Hedera wallet via QR code or mobile deep link."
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

            {/* TAB 2: EVM / UNICHAIN WALLETS */}
            <Tabs.Content value="evm" className="mt-4 space-y-3">
              <div className="rounded-[4px] border border-white/10 bg-black/45 p-3 text-xs text-[var(--axiom-ink-secondary)]">
                EVM wallets (MetaMask, Rabby, WalletConnect EVM) manage{" "}
                <strong className="text-white">
                  optional Unichain external capital sourcing
                </strong>{" "}
                only. They cannot execute native Hedera Consensus Service or
                SaucerSwap HTS settlements directly.
              </div>

              {wallets.evm.connected && wallets.evm.address && (
                <AccountSummary
                  title="CONNECTED EVM / UNICHAIN ACCOUNT"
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
                      ? "EVM connection rejected"
                      : "EVM wallet error"
                  }
                  message={wallets.evm.error}
                  onRetry={() =>
                    metamaskProvider
                      ? handleConnectEvm(metamaskProvider.key)
                      : handleConnectEvmWc()
                  }
                  onDismiss={clearEvmError}
                />
              )}

              <WalletOption
                name="MetaMask"
                networkTag="EIP-6963 / Unichain"
                description={
                  metamaskProvider
                    ? "Detected MetaMask browser extension via EIP-6963."
                    : "Standard EVM browser wallet for Unichain capital sourcing."
                }
                icon={<MetaMaskMark className="h-6 w-6" />}
                statusLabel={
                  metamaskProvider ? "INSTALLED" : "NOT DETECTED"
                }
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
                installLabel="Install MetaMask"
              />

              {otherEvmProviders.map((prov) => (
                <WalletOption
                  key={prov.key}
                  name={prov.name}
                  networkTag="EIP-6963 / EVM"
                  description={`Detected EVM wallet provider (${prov.rdns ?? "injected"}).`}
                  icon={<MetaMaskMark className="h-6 w-6" />}
                  statusLabel="INSTALLED"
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
                networkTag="EIP-155 / Unichain"
                description="Pair mobile or hardware-backed EVM wallets for Unichain chain ID 130 / 1301."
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

          <div className="mt-5 flex items-center justify-between border-t border-white/10 pt-3.5 text-[11px] text-[var(--axiom-ink-secondary)]">
            <span className="inline-flex items-center gap-1.5 font-mono-tabular">
              <ShieldCheck className="h-3.5 w-3.5 text-[#AFDDFF]" />
              Read-only discovery · Zero private keys or token approvals
            </span>
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-[3px] border border-white/15 bg-black/60 px-3 py-1.5 font-manrope text-xs text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                DONE
              </button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
