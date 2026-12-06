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
import { AuthPanel } from "@/components/onboarding/AuthPanel";
import { OnboardingSnowBackdrop } from "@/components/onboarding/OnboardingSnowBackdrop";
import { WalletConnectionDialog } from "@/components/onboarding/WalletConnectionDialog";
import { useWallets } from "@/components/providers/WalletProvider";
import { apiRequest } from "@/lib/supabase";
import { rememberServerWorkspaceId, type ServerWorkspaceEntry } from "@/lib/workspace-api";
import {
  getActiveWorkspaceSnapshot,
  getWorkspacesSnapshot,
  importWorkspace,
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
  const { accountChangeNotice, dismissAccountChangeNotice, auth } = useWallets();
  const [authorizedState, setAuthorizedState] = useState<{ userId: string; ids: string[] } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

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

  // Genuine workspaces are confirmed against the server membership list for the signed-in user.
  const sessionUserId = workspace?.mode === "wallet" ? auth.session?.user.userId ?? null : null;
  const authorizedIds = sessionUserId && authorizedState?.userId === sessionUserId ? authorizedState.ids : null;
  useEffect(() => {
    if (!sessionUserId) return;
    void apiRequest<ServerWorkspaceEntry[]>("/api/workspaces?view=records").then((res) => {
      if (!("data" in res)) {
        setAuthorizedState(null);
        return;
      }
      const ids: string[] = [];
      for (const w of res.data) {
        rememberServerWorkspaceId(sessionUserId, w.id, w.id);
        ids.push(w.id);
        if (w.importRef) {
          rememberServerWorkspaceId(sessionUserId, w.importRef, w.id);
          ids.push(w.importRef);
        }
      }
      setAuthorizedState({ userId: sessionUserId, ids });
    });
  }, [sessionUserId]);

  if (workspace === undefined || workspace === null) {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-transparent text-white">
        <OnboardingSnowBackdrop />
        <div className="relative z-10 font-manrope text-xs text-[#AFDDFF]/80">
          {workspace === null
            ? "Redirecting to onboarding..."
            : "Loading workspace..."}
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
          workspaces={workspaces}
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
          <div className="border-b border-[var(--axiom-warn)]/25 bg-[#14120C]/80 px-4 py-1.5 backdrop-blur-md sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-manrope text-[var(--axiom-warn)]">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Simulation workspace — separated from live wallet settlement
              </span>
              <Link
                href="/app/onboarding?new=1"
                className="font-manrope font-medium text-[#AFDDFF] hover:underline"
              >
                Create live workspace
              </Link>
            </div>
          </div>
        )}

        {/* Authentication & Workspace Authorization */}
        {workspace.mode === "wallet" && auth.status !== "loading" && (
          !auth.session ? (
            <div className="border-b border-white/10 bg-black/60 px-4 py-1.5 backdrop-blur-md sm:px-6">
              <AuthPanel
                onConnectEvm={() => {
                  setWalletDialogTab("evm");
                  setWalletDialogOpen(true);
                }}
              />
            </div>
          ) : (
            authorizedIds &&
            !authorizedIds.includes(workspace.id) && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--axiom-warn)]/40 bg-[#1B1810]/90 px-4 py-2 text-xs backdrop-blur-md sm:px-6">
                <span className="text-[var(--axiom-warn)]" role="alert">
                  {importError ?? "Access denied. This workspace is not in your account."}
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await importWorkspace(workspace);
                    setImportError("error" in res ? res.error.message : null);
                    if (!("error" in res) && sessionUserId) {
                      rememberServerWorkspaceId(sessionUserId, workspace.id, res.data.workspace.id);
                      setAuthorizedState((prev) => ({
                        userId: sessionUserId,
                        ids: [...(prev?.userId === sessionUserId ? prev.ids : []), workspace.id, res.data.workspace.id],
                      }));
                    }
                  }}
                  className="shrink-0 font-manrope text-[11px] text-[#AFDDFF] underline"
                >
                  Import to my account
                </button>
              </div>
            )
          )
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
