"use client";

import type { ReactNode } from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle } from "lucide-react";
import { ApplicationHeader } from "@/components/app-shell/ApplicationHeader";
import {
  ApplicationSidebar,
  SidebarContent,
} from "@/components/app-shell/ApplicationSidebar";
import { OnboardingSnowBackdrop } from "@/components/onboarding/OnboardingSnowBackdrop";
import { WalletConnectionDialog } from "@/components/onboarding/WalletConnectionDialog";
import { useWallets } from "@/components/providers/WalletProvider";
import {
  getActiveWorkspaceSnapshot,
  getWorkspacesSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type { TreasuryWorkspace } from "@/types/onboarding";

const SIDEBAR_PREF_KEY = "axiom.shell.sidebar.collapsed";
const SIDEBAR_PREF_EVENT = "axiom-sidebar-pref-change";
const EMPTY_WORKSPACES: TreasuryWorkspace[] = [];

function subscribeSidebarPref(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(SIDEBAR_PREF_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(SIDEBAR_PREF_EVENT, callback);
  };
}

function getSidebarPrefSnapshot(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

function setSidebarPref(nextCollapsed: boolean) {
  try {
    window.localStorage.setItem(SIDEBAR_PREF_KEY, nextCollapsed ? "1" : "0");
    window.dispatchEvent(new Event(SIDEBAR_PREF_EVENT));
  } catch {
    // Ignore storage restriction gracefully
  }
}

export function ApplicationShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { accountChangeNotice, dismissAccountChangeNotice } = useWallets();

  const workspace = useSyncExternalStore<TreasuryWorkspace | null | undefined>(
    subscribeWorkspaceStore,
    getActiveWorkspaceSnapshot,
    () => undefined
  );

  const workspaces = useSyncExternalStore<TreasuryWorkspace[]>(
    subscribeWorkspaceStore,
    getWorkspacesSnapshot,
    () => EMPTY_WORKSPACES
  );

  const sidebarCollapsed = useSyncExternalStore<boolean>(
    subscribeSidebarPref,
    getSidebarPrefSnapshot,
    () => false
  );

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [walletDialogOpen, setWalletDialogOpen] = useState(false);
  const [walletDialogTab, setWalletDialogTab] = useState<"hedera" | "evm">(
    "hedera"
  );

  useEffect(() => {
    if (workspace === null) {
      router.replace("/app/onboarding");
    }
  }, [router, workspace]);

  if (workspace === undefined || workspace === null) {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-transparent text-white">
        <OnboardingSnowBackdrop />
        <div className="relative z-10 font-mono-tabular text-xs text-[#AFDDFF]/80">
          {workspace === null
            ? "[ REDIRECTING_TO_ONBOARDING... ]"
            : "[ INITIALIZING_WORKSPACE_SHELL... ]"}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen bg-transparent text-white">
      <OnboardingSnowBackdrop />

      {/* Persistent Desktop Collapsible Sidebar */}
      <div className="relative z-20 flex">
        <ApplicationSidebar
          workspace={workspace}
          workspaces={workspaces}
          collapsed={sidebarCollapsed}
        />
      </div>

      {/* Main Column */}
      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <ApplicationHeader
          workspace={workspace}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarPref(!sidebarCollapsed)}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onOpenWalletDialog={(tab = "hedera") => {
            setWalletDialogTab(tab);
            setWalletDialogOpen(true);
          }}
        />

        {/* Clear Separation Banner for Demo Workspaces */}
        {workspace.mode === "demo" && (
          <div className="border-b border-[var(--axiom-warn)]/30 bg-[#14120C]/80 px-4 py-1.5 backdrop-blur-md sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 font-mono-tabular text-[var(--axiom-warn)]">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                SIMULATION WORKSPACE — Separated from live wallet settlement
              </span>
              <Link
                href="/app/onboarding?new=1"
                className="font-manrope text-[#AFDDFF] hover:underline"
              >
                Create live workspace
              </Link>
            </div>
          </div>
        )}

        {/* Account Switch Alert Banner */}
        {accountChangeNotice && (
          <div className="border-b border-[var(--axiom-warn)]/40 bg-[#1B1810]/90 px-4 py-2 backdrop-blur-md sm:px-6">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="text-[var(--axiom-warn)]">
                {accountChangeNotice}
              </span>
              <button
                type="button"
                onClick={dismissAccountChangeNotice}
                className="shrink-0 font-manrope text-[11px] text-[#AFDDFF] underline"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <main id="top" className="min-w-0 flex-1 overflow-x-clip">
          {children}
        </main>
      </div>

      {/* Responsive Mobile Navigation Drawer */}
      <Dialog.Root open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm lg:hidden" />
          <Dialog.Content
            aria-label="Mobile workspace navigation"
            className="fixed inset-y-0 left-0 z-50 w-[min(86vw,17.5rem)] border-r border-white/12 bg-[#07090B] shadow-2xl focus:outline-none lg:hidden"
          >
            <Dialog.Title className="sr-only">
              AXIOM Application Navigation
            </Dialog.Title>
            <SidebarContent
              workspace={workspace}
              workspaces={workspaces}
              collapsed={false}
              onNavigate={() => setMobileNavOpen(false)}
              onCloseMobile={() => setMobileNavOpen(false)}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Non-custodial Wallet Connection Modal */}
      <WalletConnectionDialog
        open={walletDialogOpen}
        onOpenChange={setWalletDialogOpen}
        defaultTab={walletDialogTab}
        hederaEnvironment={workspace.environment}
        unichainEnvironment={
          workspace.externalFundingEnvironment ?? "unichain-sepolia"
        }
        onConnected={(kind) => {
          if (kind === "hedera") {
            setWalletDialogOpen(false);
          }
        }}
      />
    </div>
  );
}
