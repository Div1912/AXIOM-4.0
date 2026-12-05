"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AlertTriangle,
  Bell,
  Check,
  ChevronRight,
  Copy,
  Globe,
  Info,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import { AuthPanel } from "@/components/onboarding/AuthPanel";
import { ShellPopover } from "@/components/app-shell/ShellPopover";
import { useWallets } from "@/components/providers/WalletProvider";
import { getRouteMetadata } from "@/lib/app-navigation";
import { getEvmChainLabel, HEDERA_NETWORKS } from "@/lib/networks";
import type { TreasuryWorkspace } from "@/types/onboarding";

interface NotificationItem {
  id: string;
  level: "info" | "success" | "warning" | "error" | "action";
  title: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  onDismiss?: () => void;
}

interface ApplicationHeaderProps {
  workspace: TreasuryWorkspace;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenMobileNav: () => void;
  onOpenWalletDialog: (tab?: "hedera" | "evm") => void;
}

export function ApplicationHeader({
  workspace,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenMobileNav,
  onOpenWalletDialog,
}: ApplicationHeaderProps) {
  const pathname = usePathname();
  const routeMeta = getRouteMetadata(pathname);
  const {
    wallets,
    accountChangeNotice,
    dismissAccountChangeNotice,
    switchEvmToUnichain,
    disconnectHedera,
    disconnectEvm,
    clearHederaError,
    clearEvmError,
  } = useWallets();

  const [notifOpen, setNotifOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [copiedTarget, setCopiedTarget] = useState<"hedera" | "evm" | null>(null);

  const isDemo = workspace.mode === "demo";
  const net = HEDERA_NETWORKS[workspace.environment];

  const hederaConnected =
    wallets.hedera.connected && Boolean(wallets.hedera.accountId);
  const hederaNetworkMismatch =
    !isDemo &&
    hederaConnected &&
    wallets.hedera.network !== null &&
    wallets.hedera.network !== workspace.environment;
  const hederaAccountMismatch =
    !isDemo &&
    hederaConnected &&
    wallets.hedera.accountId !== workspace.settlementAccountId;
  const unsupportedEvmNetwork =
    !isDemo &&
    wallets.evm.connected &&
    wallets.evm.chainId !== null &&
    wallets.evm.chainId !== 130 &&
    wallets.evm.chainId !== 1301;

  const isSubRoute = routeMeta.path !== routeMeta.sectionHref;

  const rawNotifications: NotificationItem[] = [];
  if (accountChangeNotice) {
    rawNotifications.push({
      id: "account-change-notice",
      level: "warning",
      title: "Connected wallet changed",
      message: accountChangeNotice,
      onDismiss: dismissAccountChangeNotice,
    });
  }
  if (hederaNetworkMismatch) {
    rawNotifications.push({
      id: `net-mismatch-${wallets.hedera.network}-${workspace.environment}`,
      level: "warning",
      title: "Hedera network mismatch",
      message: `Wallet session is on ${wallets.hedera.network}, while workspace "${workspace.name}" targets ${net.name}.`,
      actionLabel: "Switch Wallet",
      onAction: () => {
        setNotifOpen(false);
        onOpenWalletDialog("hedera");
      },
    });
  }
  if (hederaAccountMismatch) {
    rawNotifications.push({
      id: `acct-mismatch-${wallets.hedera.accountId}-${workspace.settlementAccountId}`,
      level: "action",
      title: "Different settlement account connected",
      message: `Connected ${wallets.hedera.accountId} differs from workspace target ${workspace.settlementAccountId}. No authorization permissions are shared.`,
      actionLabel: "Manage Wallets",
      onAction: () => {
        setNotifOpen(false);
        onOpenWalletDialog("hedera");
      },
    });
  }
  if (wallets.hedera.error) {
    rawNotifications.push({
      id: `hedera-err-${wallets.hedera.error}`,
      level: "error",
      title: "Hedera wallet error",
      message: wallets.hedera.error,
      onDismiss: clearHederaError,
    });
  }
  if (wallets.evm.error) {
    rawNotifications.push({
      id: `evm-err-${wallets.evm.error}`,
      level: "error",
      title: "EVM wallet error",
      message: wallets.evm.error,
      onDismiss: clearEvmError,
    });
  }
  if (!isDemo && !hederaConnected) {
    rawNotifications.push({
      id: `wallet-disconnected-${workspace.id}`,
      level: "action",
      title: "Hedera settlement wallet disconnected",
      message: `Reconnect ${workspace.settlementAccountId} to resume live wallet session binding.`,
      actionLabel: "Connect Wallet",
      onAction: () => {
        setNotifOpen(false);
        onOpenWalletDialog("hedera");
      },
    });
  }
  if (unsupportedEvmNetwork) {
    const targetUnichain =
      workspace.externalFundingEnvironment ??
      (workspace.environment === "mainnet" ? "unichain-mainnet" : "unichain-sepolia");
    rawNotifications.push({
      id: `evm-unsupported-${wallets.evm.chainId}`,
      level: "warning",
      title: "Unsupported EVM network",
      message: `Connected EVM chain ${getEvmChainLabel(
        wallets.evm.chainId
      )} is unsupported for sourcing. Switch to Unichain.`,
      actionLabel: "Switch Network",
      onAction: () => {
        void switchEvmToUnichain(targetUnichain);
      },
    });
  }
  if (isDemo) {
    rawNotifications.push({
      id: `demo-active-${workspace.id}`,
      level: "info",
      title: "Simulation workspace active",
      message:
        "Demo mode uses simulated addresses only. Real transactions and keys are disabled.",
    });
  }

  const notifications = rawNotifications.filter(
    (item) => !dismissedIds.includes(item.id)
  );
  const attentionCount = notifications.filter(
    (n) => n.level === "error" || n.level === "warning" || n.level === "action"
  ).length;

  async function copyAddress(target: "hedera" | "evm", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedTarget(target);
      window.setTimeout(() => setCopiedTarget(null), 1600);
    } catch {
      // Ignore clipboard failures in restricted browser frames
    }
  }

  const displayAddress = isDemo
    ? workspace.settlementAccountId
    : wallets.hedera.accountId ?? null;

  return (
    <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-[#07090B]/74 px-3.5 backdrop-blur-xl sm:px-5">
      {/* Left: Toggles + Breadcrumb & Context */}
      <div className="flex min-w-0 items-center gap-2 sm:gap-3">
        <button
          type="button"
          onClick={onOpenMobileNav}
          aria-label="Open navigation menu"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[4px] border border-white/12 bg-black/50 text-white/80 hover:border-[#AFDDFF]/55 hover:text-white lg:hidden"
        >
          <Menu className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={onToggleSidebar}
          aria-expanded={!sidebarCollapsed}
          aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-white/12 bg-black/50 text-white/75 transition-colors hover:border-[#AFDDFF]/55 hover:text-[#AFDDFF] lg:inline-flex"
        >
          {sidebarCollapsed ? (
            <PanelLeftOpen className="h-4 w-4" />
          ) : (
            <PanelLeftClose className="h-4 w-4" />
          )}
        </button>

        <nav
          aria-label="Breadcrumb"
          className="flex min-w-0 items-center gap-1.5 font-manrope text-xs"
        >
          <Link
            href="/app/overview"
            className="hidden text-white/55 transition-colors hover:text-[#AFDDFF] sm:inline"
          >
            {workspace.name}
          </Link>
          <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-white/30 sm:inline" />
          <Link
            href={routeMeta.sectionHref}
            className={`truncate transition-colors hover:text-[#AFDDFF] ${
              isSubRoute ? "text-white/65" : "font-medium text-white"
            }`}
          >
            {routeMeta.sectionTitle}
          </Link>
          {isSubRoute && (
            <>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-white/30" />
              <span className="truncate font-medium text-white">
                {routeMeta.title}
              </span>
            </>
          )}
        </nav>
      </div>

      {/* Right: Environment Indicator + Notifications + Wallet Control */}
      <div className="flex shrink-0 items-center gap-2">
        {/* Network / Environment Indicator */}
        <span
          className={`hidden items-center gap-1.5 rounded-[4px] border px-2.5 py-1 font-mono-tabular text-[11px] sm:inline-flex ${
            hederaNetworkMismatch
              ? "border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
              : isDemo
                ? "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                : "border-white/12 bg-black/50 text-white/85"
          }`}
        >
          {hederaNetworkMismatch ? (
            <AlertTriangle className="h-3 w-3 shrink-0" />
          ) : (
            <Globe className="h-3 w-3 shrink-0 text-[#AFDDFF]" />
          )}
          <span>
            {hederaNetworkMismatch
              ? `Mismatch (${wallets.hedera.network})`
              : isDemo
                ? "Simulation"
                : net.name}
          </span>
        </span>

        {/* Notification Center */}
        <ShellPopover
          open={notifOpen}
          onOpenChange={(next) => {
            setNotifOpen(next);
            if (next) setWalletOpen(false);
          }}
          align="right"
          widthClass="w-[min(92vw,21rem)]"
          label="Notification center"
          trigger={(props) => (
            <button
              type="button"
              {...props}
              aria-label={`Notifications${
                notifications.length > 0 ? ` (${notifications.length})` : ""
              }`}
              className="relative inline-flex h-9 w-9 items-center justify-center rounded-[4px] border border-white/12 bg-black/50 text-white/80 transition-colors hover:border-[#AFDDFF]/55 hover:text-white"
            >
              <Bell className="h-4 w-4" />
              {notifications.length > 0 && (
                <span
                  aria-hidden="true"
                  className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ${
                    attentionCount > 0 ? "bg-[var(--axiom-warn)]" : "bg-[#AFDDFF]"
                  }`}
                />
              )}
            </button>
          )}
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between border-b border-white/10 pb-2">
              <span className="font-mono-tabular text-[10px] tracking-wider text-[var(--axiom-ink-secondary)]">
                NOTIFICATION CENTER
              </span>
              <span className="font-mono-tabular text-[10px] text-[#AFDDFF]">
                {notifications.length} active
              </span>
            </div>

            {notifications.length === 0 ? (
              <div className="rounded-[4px] border border-white/10 bg-black/45 px-3 py-5 text-center">
                <Bell className="mx-auto h-4 w-4 text-white/35" />
                <div className="mt-2 font-manrope text-xs font-medium text-white/80">
                  No active notifications
                </div>
                <p className="mt-1 text-[11px] text-[var(--axiom-ink-secondary)]">
                  Agent decisions and execution alerts will appear here when enabled.
                </p>
              </div>
            ) : (
              <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
                {notifications.map((item) => {
                  const tone =
                    item.level === "error"
                      ? "border-[var(--axiom-danger)]/40 bg-[var(--axiom-danger-dim)]"
                      : item.level === "warning" || item.level === "action"
                        ? "border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)]"
                        : item.level === "success"
                          ? "border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)]"
                          : "border-white/12 bg-black/45";
                  return (
                    <div
                      key={item.id}
                      className={`rounded-[4px] border p-2.5 text-xs ${tone}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-manrope font-medium text-white">
                          {item.level === "error" ? (
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-danger)]" />
                          ) : item.level === "warning" || item.level === "action" ? (
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-warn)]" />
                          ) : (
                            <Info className="h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
                          )}
                          <span>{item.title}</span>
                        </div>
                        <button
                          type="button"
                          aria-label={`Dismiss ${item.title}`}
                          onClick={() => {
                            item.onDismiss?.();
                            setDismissedIds((prev) =>
                              prev.includes(item.id) ? prev : [...prev, item.id]
                            );
                          }}
                          className="text-white/45 hover:text-white"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-white/75">
                        {item.message}
                      </p>
                      {item.actionLabel && item.onAction && (
                        <button
                          type="button"
                          onClick={item.onAction}
                          className="mt-2 inline-flex items-center rounded-[3px] border border-white/20 bg-black/60 px-2 py-1 font-manrope text-[11px] font-medium text-[#AFDDFF] hover:border-[#AFDDFF]/60"
                        >
                          {item.actionLabel}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </ShellPopover>

        {/* Wallet Account Menu */}
        <ShellPopover
          open={walletOpen}
          onOpenChange={(next) => {
            setWalletOpen(next);
            if (next) setNotifOpen(false);
          }}
          align="right"
          widthClass="w-[min(92vw,20.5rem)]"
          label="Wallet and network controls"
          trigger={(props) => (
            <button
              type="button"
              {...props}
              className={`inline-flex h-9 items-center gap-2 rounded-[4px] border px-2.5 font-manrope text-xs font-medium transition-colors sm:px-3 ${
                isDemo
                  ? "border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)] hover:border-[var(--axiom-warn)]"
                  : hederaConnected
                    ? "border-[var(--axiom-accent-border)] bg-black/55 text-white hover:border-[#AFDDFF]/60"
                    : "border-[#AFDDFF]/45 bg-[#AFDDFF]/12 text-[#AFDDFF] hover:bg-[#AFDDFF]/20"
              }`}
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  isDemo
                    ? "bg-[var(--axiom-warn)]"
                    : hederaConnected
                      ? "bg-[var(--axiom-accent)]"
                      : "bg-[#AFDDFF]/60"
                }`}
              />
              <Wallet className="h-3.5 w-3.5 shrink-0" />
              <span className="max-w-[104px] truncate font-mono-tabular sm:max-w-none">
                {isDemo
                  ? "Demo Mode"
                  : displayAddress
                    ? displayAddress
                    : "Connect Wallet"}
              </span>
            </button>
          )}
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between border-b border-white/10 pb-2">
              <span className="font-mono-tabular text-[10px] tracking-wider text-[var(--axiom-ink-secondary)]">
                WALLET &amp; NETWORK
              </span>
              <span className="font-mono-tabular text-[10px] text-[#AFDDFF]">
                {isDemo
                  ? "SIMULATION"
                  : hederaConnected
                    ? wallets.hedera.verifiedOwnership
                      ? "VERIFIED"
                      : "CONNECTED"
                    : "DISCONNECTED"}
              </span>
            </div>

            {!isDemo && <AuthPanel onConnectEvm={() => onOpenWalletDialog("evm")} />}

            {/* Hedera Account Card */}
            <div className="rounded-[4px] border border-white/10 bg-black/50 p-2.5">
              <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[var(--axiom-ink-secondary)]">
                <span>HEDERA SETTLEMENT</span>
                <span>
                  {isDemo
                    ? "Simulated"
                    : wallets.hedera.walletName ?? "Not Linked"}
                </span>
              </div>
              {displayAddress ? (
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <code className="truncate font-mono-tabular text-xs font-semibold text-white">
                    {displayAddress}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyAddress("hedera", displayAddress)}
                    aria-label="Copy Hedera address"
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[3px] border border-white/12 bg-black/60 text-white/75 hover:border-[#AFDDFF]/55 hover:text-[#AFDDFF]"
                  >
                    {copiedTarget === "hedera" ? (
                      <Check className="h-3.5 w-3.5 text-[var(--axiom-accent)]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              ) : (
                <div className="mt-1 text-xs text-white/65">
                  No Hedera wallet connected for {workspace.settlementAccountId}.
                </div>
              )}
              <div className="mt-1.5 font-mono-tabular text-[10px] text-[#AFDDFF]/85">
                Target:{" "}
                {isDemo
                  ? `${net.name} (Simulated)`
                  : wallets.hedera.network
                    ? HEDERA_NETWORKS[wallets.hedera.network].name
                    : net.name}
              </div>
            </div>

            {/* Optional Unichain / EVM Card */}
            <div className="rounded-[4px] border border-white/10 bg-black/50 p-2.5">
              <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[var(--axiom-ink-secondary)]">
                <span>EVM / UNICHAIN</span>
                <span>
                  {wallets.evm.connected
                    ? getEvmChainLabel(wallets.evm.chainId)
                    : "Optional"}
                </span>
              </div>
              {wallets.evm.connected && wallets.evm.address ? (
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <code className="truncate font-mono-tabular text-[11px] text-white">
                    {wallets.evm.address}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyAddress("evm", wallets.evm.address!)}
                    aria-label="Copy EVM address"
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[3px] border border-white/12 bg-black/60 text-white/75 hover:border-[#AFDDFF]/55 hover:text-[#AFDDFF]"
                  >
                    {copiedTarget === "evm" ? (
                      <Check className="h-3.5 w-3.5 text-[var(--axiom-accent)]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              ) : (
                <div className="mt-1 text-[11px] text-white/60">
                  {workspace.externalFundingAccountAddress
                    ? `Configured: ${workspace.externalFundingAccountAddress}`
                    : "Not configured"}
                </div>
              )}
            </div>

            <div className="flex items-start gap-2 rounded-[4px] border border-white/10 bg-black/40 px-2.5 py-2 text-[11px] text-[var(--axiom-ink-secondary)]">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
              <span>
                Read-only client state. Wallet connection authorizes zero tokens
                or backend sessions.
              </span>
            </div>

            <div className="flex items-center gap-2 border-t border-white/10 pt-2">
              {isDemo ? (
                <Link
                  href="/app/onboarding?new=1"
                  onClick={() => setWalletOpen(false)}
                  className="inline-flex flex-1 min-h-[34px] items-center justify-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff]"
                >
                  <Wallet className="h-3.5 w-3.5" />
                  Create Live Workspace
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setWalletOpen(false);
                    onOpenWalletDialog("hedera");
                  }}
                  className="inline-flex flex-1 min-h-[34px] items-center justify-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff]"
                >
                  <Wallet className="h-3.5 w-3.5" />
                  Manage Wallets
                </button>
              )}
              {(hederaConnected || wallets.evm.connected) && (
                <button
                  type="button"
                  onClick={() => {
                    void disconnectHedera();
                    void disconnectEvm();
                    setWalletOpen(false);
                  }}
                  className="inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-[4px] border border-white/15 bg-black/60 px-3 font-manrope text-xs text-white/80 hover:border-[var(--axiom-danger)]/50 hover:text-[var(--axiom-danger)]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Disconnect
                </button>
              )}
            </div>
          </div>
        </ShellPopover>
      </div>
    </header>
  );
}
