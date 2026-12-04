"use client";

import type { KeyboardEvent } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  Activity,
  BookOpen,
  Cpu,
  ExternalLink,
  Landmark,
  LayoutGrid,
  Settings,
  ShieldCheck,
  X,
} from "lucide-react";
import { AxiomMark, GithubMark } from "@/components/icons/BrandMarks";
import { WorkspaceSelector } from "@/components/app-shell/WorkspaceSelector";
import { useWallets } from "@/components/providers/WalletProvider";
import {
  SIDEBAR_GROUPS,
  isNavItemActive,
  type AppNavIconId,
  type NavItemConfig,
} from "@/lib/app-navigation";
import { HEDERA_NETWORKS } from "@/lib/networks";
import type { TreasuryWorkspace } from "@/types/onboarding";

function renderNavIcon(icon: AppNavIconId, className: string) {
  switch (icon) {
    case "overview":
      return <LayoutGrid className={className} strokeWidth={1.75} />;
    case "intelligence":
      return <Cpu className={className} strokeWidth={1.75} />;
    case "treasury":
      return <Landmark className={className} strokeWidth={1.75} />;
    case "activity":
      return <Activity className={className} strokeWidth={1.75} />;
    case "trust":
      return <ShieldCheck className={className} strokeWidth={1.75} />;
    case "settings":
      return <Settings className={className} strokeWidth={1.75} />;
    case "docs":
      return <BookOpen className={className} strokeWidth={1.75} />;
    case "github":
      return <GithubMark className={className} />;
  }
}

interface SidebarContentProps {
  workspace: TreasuryWorkspace;
  workspaces: TreasuryWorkspace[];
  collapsed?: boolean;
  onNavigate?: () => void;
  onCloseMobile?: () => void;
}

export function SidebarContent({
  workspace,
  workspaces,
  collapsed = false,
  onNavigate,
  onCloseMobile,
}: SidebarContentProps) {
  const pathname = usePathname();
  const { wallets } = useWallets();

  const net = HEDERA_NETWORKS[workspace.environment];
  const isDemo = workspace.mode === "demo";
  const walletConnected = wallets.hedera.connected && Boolean(wallets.hedera.accountId);

  function handleNavKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (
      e.key !== "ArrowDown" &&
      e.key !== "ArrowUp" &&
      e.key !== "Home" &&
      e.key !== "End"
    ) {
      return;
    }
    const links = Array.from(
      e.currentTarget.querySelectorAll<HTMLAnchorElement>("a[data-sidebar-link]")
    );
    if (links.length === 0) return;
    const currentIndex = links.indexOf(document.activeElement as HTMLAnchorElement);
    e.preventDefault();
    if (e.key === "Home") {
      links[0]?.focus();
      return;
    }
    if (e.key === "End") {
      links[links.length - 1]?.focus();
      return;
    }
    const delta = e.key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      currentIndex === -1
        ? 0
        : (currentIndex + delta + links.length) % links.length;
    links[nextIndex]?.focus();
  }

  function renderNavLink(item: NavItemConfig) {
    const active = !item.external && isNavItemActive(pathname, item.href);

    const linkClass = `group flex items-center rounded-[5px] border font-manrope text-[13px] transition-colors ${
      collapsed
        ? "h-10 w-full justify-center px-0"
        : "min-h-[38px] gap-2.5 px-2.5 py-2"
    } ${
      active
        ? "border-[#AFDDFF]/40 bg-[#AFDDFF]/12 text-white"
        : "border-transparent text-white/75 hover:border-white/10 hover:bg-white/[0.04] hover:text-white"
    }`;

    const content = (
      <>
        <span
          className={`shrink-0 transition-colors ${
            active
              ? "text-[#AFDDFF]"
              : "text-white/55 group-hover:text-[#AFDDFF]"
          }`}
        >
          {renderNavIcon(item.icon, "h-4 w-4")}
        </span>
        {!collapsed && (
          <span className="flex-1 truncate font-medium">{item.label}</span>
        )}
        {!collapsed && item.external && (
          <ExternalLink className="h-3 w-3 shrink-0 text-white/35 group-hover:text-white/70" />
        )}
      </>
    );

    const anchor = item.external ? (
      <a
        key={item.id}
        href={item.href}
        target="_blank"
        rel="noopener noreferrer"
        data-sidebar-link="true"
        onClick={onNavigate}
        aria-label={collapsed ? item.label : undefined}
        className={linkClass}
      >
        {content}
      </a>
    ) : (
      <Link
        key={item.id}
        href={item.href}
        data-sidebar-link="true"
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        aria-label={collapsed ? item.label : undefined}
        className={linkClass}
      >
        {content}
      </Link>
    );

    if (!collapsed) return anchor;

    return (
      <Tooltip.Root key={item.id}>
        <Tooltip.Trigger asChild>{anchor}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side="right"
            sideOffset={8}
            className="z-50 rounded-[4px] border border-white/15 bg-[#090C0F] px-2.5 py-1 font-manrope text-xs font-medium text-white shadow-xl"
          >
            {item.label}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    );
  }

  return (
    <Tooltip.Provider delayDuration={150}>
      <div className="flex h-full flex-col bg-[#07090B]/78 backdrop-blur-xl">
        {/* Branding */}
        <div
          className={`flex h-14 shrink-0 items-center border-b border-white/10 ${
            collapsed ? "justify-center px-2" : "justify-between px-4"
          }`}
        >
          <Link
            href="/app/overview"
            onClick={onNavigate}
            className="inline-flex items-center gap-2.5 text-white transition-opacity hover:opacity-85"
            aria-label="AXIOM Overview"
          >
            <AxiomMark className="h-6 w-6 shrink-0 text-white" accent="#AFDDFF" />
            {!collapsed && (
              <span className="font-graphik text-[17px] leading-none tracking-tight text-white">
                AXIOM
              </span>
            )}
          </Link>
          {!collapsed &&
            (onCloseMobile ? (
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close navigation menu"
                className="inline-flex h-8 w-8 items-center justify-center rounded-[4px] border border-white/12 bg-black/50 text-white/75 hover:border-[#AFDDFF]/55 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              <span className="rounded-[3px] border border-white/12 bg-white/[0.04] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[#AFDDFF]">
                4.0
              </span>
            ))}
        </div>

        {/* Workspace Selector */}
        <div className={collapsed ? "p-2.5" : "p-3"}>
          <WorkspaceSelector
            workspace={workspace}
            workspaces={workspaces}
            collapsed={collapsed}
            onNavigate={onNavigate}
          />
        </div>

        {/* Navigation Groups */}
        <nav
          aria-label="Application navigation"
          onKeyDown={handleNavKeyDown}
          className="flex-1 space-y-5 overflow-y-auto px-2.5 py-2"
        >
          {SIDEBAR_GROUPS.map((group) => (
            <div key={group.id}>
              {!collapsed && (
                <div className="mb-1.5 px-2.5 font-mono-tabular text-[10px] uppercase tracking-wider text-white/40">
                  {group.label}
                </div>
              )}
              <div className="space-y-0.5">
                {group.items.map(renderNavLink)}
              </div>
            </div>
          ))}
        </nav>

        {/* Environment & Connection Footer */}
        <div className="shrink-0 border-t border-white/10 p-3">
          {collapsed ? (
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <div
                  tabIndex={0}
                  className="mx-auto flex h-9 w-9 items-center justify-center rounded-[4px] border border-white/12 bg-black/50"
                  aria-label={`${isDemo ? "Simulation" : net.name} — ${
                    isDemo
                      ? "Demo Mode"
                      : walletConnected
                        ? `Connected ${wallets.hedera.accountId}`
                        : "Wallet Disconnected"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      isDemo
                        ? "bg-[var(--axiom-warn)]"
                        : walletConnected
                          ? "bg-[var(--axiom-accent)]"
                          : "bg-white/35"
                    }`}
                  />
                </div>
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content
                  side="right"
                  sideOffset={8}
                  className="z-50 rounded-[4px] border border-white/15 bg-[#090C0F] px-2.5 py-1.5 font-mono-tabular text-[11px] text-white shadow-xl"
                >
                  <div>{isDemo ? "Simulated Demo" : net.name}</div>
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    {isDemo
                      ? workspace.settlementAccountId
                      : walletConnected
                        ? wallets.hedera.accountId
                        : "Wallet Disconnected"}
                  </div>
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          ) : (
            <div className="rounded-[4px] border border-white/10 bg-black/45 px-2.5 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                  ENVIRONMENT
                </span>
                <span
                  className={`font-mono-tabular text-[10px] font-medium ${
                    isDemo ? "text-[var(--axiom-warn)]" : "text-[#AFDDFF]"
                  }`}
                >
                  {isDemo ? "SIMULATION" : net.environment.toUpperCase()}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    isDemo
                      ? "bg-[var(--axiom-warn)]"
                      : walletConnected
                        ? "bg-[var(--axiom-accent)]"
                        : "bg-white/35"
                  }`}
                />
                <span className="truncate font-mono-tabular text-[11px] text-white/85">
                  {isDemo
                    ? "No real keys active"
                    : walletConnected
                      ? wallets.hedera.accountId
                      : "Wallet disconnected"}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </Tooltip.Provider>
  );
}

export function ApplicationSidebar({
  workspace,
  workspaces,
  collapsed,
}: {
  workspace: TreasuryWorkspace;
  workspaces: TreasuryWorkspace[];
  collapsed: boolean;
}) {
  return (
    <aside
      aria-label="Primary application sidebar"
      className={`hidden shrink-0 border-r border-white/10 transition-[width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] lg:block ${
        collapsed ? "w-[68px]" : "w-[232px]"
      }`}
    >
      <div className="sticky top-0 h-screen">
        <SidebarContent
          workspace={workspace}
          workspaces={workspaces}
          collapsed={collapsed}
        />
      </div>
    </aside>
  );
}
