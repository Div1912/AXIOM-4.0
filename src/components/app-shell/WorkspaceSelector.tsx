"use client";

import { useState } from "react";
import Link from "next/link";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Check, ChevronsUpDown, Plus, SlidersHorizontal } from "lucide-react";
import { HederaMark } from "@/components/icons/BrandMarks";
import { ShellPopover } from "@/components/app-shell/ShellPopover";
import { HEDERA_NETWORKS } from "@/lib/networks";
import { setActiveWorkspaceId } from "@/lib/workspace-storage";
import type { TreasuryWorkspace } from "@/types/onboarding";

interface WorkspaceSelectorProps {
  workspace: TreasuryWorkspace;
  workspaces: TreasuryWorkspace[];
  collapsed?: boolean;
  onNavigate?: () => void;
}

export function WorkspaceSelector({
  workspace,
  workspaces,
  collapsed = false,
  onNavigate,
}: WorkspaceSelectorProps) {
  const [open, setOpen] = useState(false);
  const net = HEDERA_NETWORKS[workspace.environment];
  const isDemo = workspace.mode === "demo";

  const triggerButton = (props: {
    id: string;
    "aria-expanded": boolean;
    "aria-controls": string;
    "aria-haspopup": "dialog";
    onClick: () => void;
  }) => {
    const button = (
      <button
        type="button"
        {...props}
        aria-label={`Workspace: ${workspace.name}`}
        className={`flex w-full items-center rounded-[5px] border border-white/12 bg-black/50 text-left transition-colors hover:border-[#AFDDFF]/55 hover:bg-white/[0.04] ${
          collapsed ? "justify-center px-2 py-2.5" : "justify-between gap-2.5 px-2.5 py-2"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] border ${
              isDemo
                ? "border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                : "border-[#AFDDFF]/40 bg-[#AFDDFF]/10 text-[#AFDDFF]"
            }`}
          >
            <HederaMark className="h-4 w-4" />
          </span>

          {!collapsed && (
            <div className="min-w-0">
              <div className="truncate font-display text-xs font-semibold text-white">
                {workspace.name}
              </div>
              <div className="flex items-center gap-1.5 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                <span>Hedera</span>
                <span>·</span>
                <span className={isDemo ? "text-[var(--axiom-warn)]" : "text-[#AFDDFF]"}>
                  {isDemo ? "Demo" : net.environment === "mainnet" ? "Mainnet" : "Testnet"}
                </span>
              </div>
            </div>
          )}
        </div>

        {!collapsed && (
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-white/45" />
        )}
      </button>
    );

    if (!collapsed) return button;

    return (
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{button}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side="right"
            sideOffset={8}
            className="z-50 rounded-[4px] border border-white/15 bg-[#090C0F] px-2.5 py-1.5 font-manrope text-xs text-white shadow-xl"
          >
            <div className="font-medium">{workspace.name}</div>
            <div className="font-mono-tabular text-[10px] text-[#AFDDFF]">
              Hedera · {isDemo ? "Simulated Demo" : net.name}
            </div>
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    );
  };

  return (
    <ShellPopover
      open={open}
      onOpenChange={setOpen}
      align="left"
      widthClass="w-[264px]"
      label="Treasury workspace selector"
      trigger={triggerButton}
    >
      <div className="space-y-2.5">
        <div className="flex items-center justify-between border-b border-white/10 pb-2">
          <span className="font-mono-tabular text-[10px] tracking-wider text-[var(--axiom-ink-secondary)]">
            TREASURY WORKSPACE
          </span>
          <span
            className={`rounded-[3px] px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium ${
              isDemo
                ? "bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                : "bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]"
            }`}
          >
            {isDemo ? "DEMO" : "ACTIVE"}
          </span>
        </div>

        <div className="space-y-1">
          {workspaces.map((item) => {
            const isActive = item.id === workspace.id;
            const itemNet = HEDERA_NETWORKS[item.environment];
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (!isActive) {
                    setActiveWorkspaceId(item.id);
                  }
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-[4px] border px-2.5 py-2 text-left transition-colors ${
                  isActive
                    ? "border-[#AFDDFF]/45 bg-[#AFDDFF]/10"
                    : "border-white/10 bg-black/40 hover:border-white/25"
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate font-display text-xs font-semibold text-white">
                    {item.name}
                  </div>
                  <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                    {item.settlementAccountId} ·{" "}
                    {item.mode === "demo" ? "Simulation" : itemNet.name}
                  </div>
                </div>
                {isActive && <Check className="h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 gap-1 border-t border-white/10 pt-2">
          <Link
            href="/app/onboarding?edit=1"
            onClick={() => {
              setOpen(false);
              onNavigate?.();
            }}
            className="flex items-center gap-2 rounded-[4px] px-2.5 py-1.5 font-manrope text-xs text-white/85 transition-colors hover:bg-white/[0.06] hover:text-[#AFDDFF]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#AFDDFF]" />
            Manage Configuration
          </Link>
          <Link
            href="/app/onboarding?new=1"
            onClick={() => {
              setOpen(false);
              onNavigate?.();
            }}
            className="flex items-center gap-2 rounded-[4px] px-2.5 py-1.5 font-manrope text-xs text-white/85 transition-colors hover:bg-white/[0.06] hover:text-[#AFDDFF]"
          >
            <Plus className="h-3.5 w-3.5 text-[#AFDDFF]" />
            New Workspace via Onboarding
          </Link>
        </div>
      </div>
    </ShellPopover>
  );
}
