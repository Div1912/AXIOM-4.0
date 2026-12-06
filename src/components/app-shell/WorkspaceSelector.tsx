"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, ChevronsUpDown, Plus, SlidersHorizontal } from "lucide-react";
import { HederaMark } from "@/components/icons/BrandMarks";
import { ShellPopover } from "@/components/app-shell/ShellPopover";
import { HEDERA_NETWORKS } from "@/lib/networks";
import { setActiveWorkspaceId } from "@/lib/workspace-storage";
import type { TreasuryWorkspace } from "@/types/onboarding";

interface WorkspaceSelectorProps {
  workspace: TreasuryWorkspace;
  workspaces: TreasuryWorkspace[];
  compact?: boolean;
  onNavigate?: () => void;
}

export function WorkspaceSelector({
  workspace,
  workspaces,
  compact = false,
  onNavigate,
}: WorkspaceSelectorProps) {
  const [open, setOpen] = useState(false);
  const isDemo = workspace.mode === "demo";

  const triggerButton = (props: {
    id: string;
    "aria-expanded": boolean;
    "aria-controls": string;
    "aria-haspopup": "dialog";
    onClick: () => void;
  }) => (
    <button
      type="button"
      {...props}
      aria-label={`Switch workspace (${workspace.name})`}
      className={`inline-flex items-center gap-2 rounded-[6px] border border-white/12 bg-white/[0.03] text-left transition-colors hover:border-[#AFDDFF]/45 hover:bg-white/[0.06] ${
        compact ? "h-9 px-2.5" : "h-9 max-w-[230px] px-2.5"
      }`}
    >
      <span
        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] ${
          isDemo
            ? "bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
            : "bg-[#AFDDFF]/12 text-[#AFDDFF]"
        }`}
      >
        <HederaMark className="h-3.5 w-3.5" />
      </span>
      <span className="max-w-[130px] truncate font-manrope text-xs font-medium text-white sm:max-w-[165px]">
        {workspace.name}
      </span>
      <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-white/45" />
    </button>
  );

  return (
    <ShellPopover
      open={open}
      onOpenChange={setOpen}
      align="left"
      widthClass="w-[272px]"
      label="Treasury workspace switcher"
      trigger={triggerButton}
    >
      <div className="space-y-2.5">
        <div className="flex items-center justify-between border-b border-white/10 pb-2">
          <span className="font-manrope text-xs font-medium text-white/80">
            Workspaces
          </span>
          <span
            className={`rounded-[4px] px-2 py-0.5 font-manrope text-[11px] font-medium ${
              isDemo
                ? "bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                : "bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]"
            }`}
          >
            {isDemo ? "Simulation" : "Live"}
          </span>
        </div>

        <div className="max-h-60 space-y-1 overflow-y-auto">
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
                className={`flex w-full items-center justify-between gap-2 rounded-[5px] border px-2.5 py-2 text-left transition-colors ${
                  isActive
                    ? "border-[#AFDDFF]/45 bg-[#AFDDFF]/10"
                    : "border-transparent bg-white/[0.02] hover:border-white/15 hover:bg-white/[0.04]"
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate font-manrope text-xs font-medium text-white">
                    {item.name}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--axiom-ink-secondary)]">
                    <span className="font-mono-tabular">{item.settlementAccountId}</span>
                    <span>·</span>
                    <span>{item.mode === "demo" ? "Simulation" : itemNet.shortName}</span>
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
            className="flex items-center gap-2 rounded-[5px] px-2.5 py-1.5 font-manrope text-xs text-white/85 transition-colors hover:bg-white/[0.06] hover:text-[#AFDDFF]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#AFDDFF]" />
            Workspace Settings
          </Link>
          <Link
            href="/app/onboarding?new=1"
            onClick={() => {
              setOpen(false);
              onNavigate?.();
            }}
            className="flex items-center gap-2 rounded-[5px] px-2.5 py-1.5 font-manrope text-xs text-white/85 transition-colors hover:bg-white/[0.06] hover:text-[#AFDDFF]"
          >
            <Plus className="h-3.5 w-3.5 text-[#AFDDFF]" />
            New Workspace
          </Link>
        </div>
      </div>
    </ShellPopover>
  );
}
