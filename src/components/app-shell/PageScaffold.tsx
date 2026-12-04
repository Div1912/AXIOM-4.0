"use client";

import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowUpRight, Layers, ShieldCheck, SlidersHorizontal, Wallet } from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
import {
  APP_ROUTES,
  SECTION_TABS,
  type AppLayoutVariant,
  type AppRouteMetadata,
  type AppRoutePath,
} from "@/lib/app-navigation";
import { HEDERA_NETWORKS } from "@/lib/networks";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type { TreasuryWorkspace } from "@/types/onboarding";

const LAYOUT_WIDTH_CLASS: Record<AppLayoutVariant, string> = {
  overview: "max-w-[1380px]",
  intelligence: "max-w-[1440px]",
  table: "max-w-[1480px]",
  management: "max-w-[1160px]",
};

export function PageContainer({
  layout,
  children,
}: {
  layout: AppLayoutVariant;
  children: ReactNode;
}) {
  return (
    <div
      className={`mx-auto w-full px-4 py-6 sm:px-6 lg:px-8 lg:py-7 ${LAYOUT_WIDTH_CLASS[layout]}`}
    >
      {children}
    </div>
  );
}

export function ApplicationSectionView({ route }: { route: AppRoutePath }) {
  const meta: AppRouteMetadata = APP_ROUTES[route];
  const tabs = meta.sectionKey ? SECTION_TABS[meta.sectionKey] : null;
  const { wallets } = useWallets();

  const workspace = useSyncExternalStore<TreasuryWorkspace | null | undefined>(
    subscribeWorkspaceStore,
    getActiveWorkspaceSnapshot,
    () => undefined
  );

  if (!workspace) {
    return null;
  }

  const net = HEDERA_NETWORKS[workspace.environment];

  return (
    <PageContainer layout={meta.layout}>
      {/* Contextual Page Header & Section Navigation */}
      <div className="border-b border-white/10 pb-5">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div className="min-w-0">
            <div className="font-mono-tabular text-[11px] tracking-wider text-[#AFDDFF]/85">
              [ {meta.sectionTitle.toUpperCase()} ]
            </div>
            <h1 className="mt-1.5 font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
              {meta.title}
            </h1>
            <p className="mt-1.5 max-w-[68ch] text-sm text-[var(--axiom-ink-secondary)]">
              {meta.description}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {(route === "/app/overview" || route === "/app/settings") && (
              <Link
                href="/app/onboarding?edit=1"
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/50 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Edit Configuration
              </Link>
            )}
            <span className="inline-flex min-h-[36px] items-center rounded-[4px] border border-white/12 bg-black/45 px-3 font-mono-tabular text-[11px] text-white/75">
              {meta.phaseTag}
            </span>
          </div>
        </div>

        {tabs && (
          <nav
            aria-label={`${meta.sectionTitle} sections`}
            className="mt-5 -mb-[21px] flex items-center gap-1 overflow-x-auto pb-px"
          >
            {tabs.map((tab) => {
              const active = route === tab.href;
              return (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={active ? "page" : undefined}
                  className={`whitespace-nowrap border-b-2 px-3.5 py-2.5 font-manrope text-xs font-medium transition-colors ${
                    active
                      ? "border-[#AFDDFF] text-white"
                      : "border-transparent text-[var(--axiom-ink-secondary)] hover:border-white/20 hover:text-white"
                  }`}
                >
                  {tab.label}
                </Link>
              );
            })}
          </nav>
        )}
      </div>

      {/* Reusable Phase Placeholder Container */}
      <div className="mt-6 space-y-5">
        <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/72 p-5 backdrop-blur-md sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 font-mono-tabular text-[11px] text-[#AFDDFF]">
                <Layers className="h-3.5 w-3.5" />
                <span>SCHEDULED MODULE CONTAINER</span>
              </div>
              <h2 className="font-display text-base font-semibold text-white">
                {meta.title} is scoped outside Phase 03.02
              </h2>
            </div>

            <span
              className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 font-mono-tabular text-[11px] ${
                workspace.mode === "demo"
                  ? "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                  : "border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]"
              }`}
            >
              {workspace.mode === "demo"
                ? "SIMULATED WORKSPACE"
                : `${net.name.toUpperCase()} BINDING`}
            </span>
          </div>

          <p className="mt-4 max-w-[74ch] text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
            This surface uses the persistent AXIOM application shell established in
            Phase 03.02. Financial telemetry, execution pipelines, and agent
            interfaces for this route will be mounted here without altering
            global navigation or wallet state.
          </p>

          {/* Verified Phase 03.01 Non-Sensitive Context Only */}
          <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-[4px] border border-white/10 bg-black/45 p-3.5">
              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                ACTIVE WORKSPACE
              </div>
              <div className="mt-1 truncate font-display text-sm font-semibold text-white">
                {workspace.name}
              </div>
              <div className="mt-0.5 font-mono-tabular text-[11px] text-[#AFDDFF]">
                {workspace.mode === "demo" ? "Simulation Mode" : net.name} ·{" "}
                {workspace.defaultSettlementAsset}
              </div>
            </div>

            <div className="rounded-[4px] border border-white/10 bg-black/45 p-3.5">
              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                SETTLEMENT IDENTITY
              </div>
              <div className="mt-1 flex items-center gap-1.5 font-mono-tabular text-sm font-semibold text-white">
                <Wallet className="h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
                <span className="truncate">{workspace.settlementAccountId}</span>
              </div>
              <div className="mt-0.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                {workspace.mode === "demo"
                  ? "Simulated address (no live keys)"
                  : wallets.hedera.connected && wallets.hedera.accountId
                    ? `Live session: ${wallets.hedera.accountId}`
                    : "Session disconnected — reconnect in header"}
              </div>
            </div>

            <div className="rounded-[4px] border border-white/10 bg-black/45 p-3.5">
              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                POLICY GUARDRAILS
              </div>
              <div className="mt-1 flex items-center gap-1.5 font-mono-tabular text-sm font-semibold text-white">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-accent)]" />
                <span>
                  {workspace.policy.maxPerOperationUsdc} /{" "}
                  {workspace.policy.maxDailySpendUsdc} USDC
                </span>
              </div>
              <div className="mt-0.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                Per-op / daily max ·{" "}
                {workspace.policy.requireHumanApproval
                  ? "Human approval required"
                  : "Policy-bounded"}
              </div>
            </div>
          </div>

          {tabs && (
            <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-white/10 pt-4">
              <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                Contextual routes:
              </span>
              {tabs
                .filter((t) => t.href !== route)
                .map((t) => (
                  <Link
                    key={t.href}
                    href={t.href}
                    className="inline-flex items-center gap-1 rounded-[3px] border border-white/12 bg-black/45 px-2.5 py-1 font-manrope text-[11px] text-white/80 transition-colors hover:border-[#AFDDFF]/50 hover:text-[#AFDDFF]"
                  >
                    {t.label}
                    <ArrowUpRight className="h-3 w-3" />
                  </Link>
                ))}
            </div>
          )}
        </div>
      </div>
    </PageContainer>
  );
}
