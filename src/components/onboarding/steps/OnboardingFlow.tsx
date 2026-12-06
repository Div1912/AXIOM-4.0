"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useWallets } from "@/components/providers/WalletProvider";
import { OnboardingLayout } from "@/components/onboarding/OnboardingLayout";
import { WalletConnectionDialog } from "@/components/onboarding/WalletConnectionDialog";
import { ConnectWalletStep } from "@/components/onboarding/steps/ConnectWalletStep";
import { CreateWorkspaceStep } from "@/components/onboarding/steps/CreateWorkspaceStep";
import { apiRequest } from "@/lib/supabase";
import { inspectHederaAccount } from "@/lib/wallets/hedera-mirror";
import { rememberServerWorkspaceId } from "@/lib/workspace-api";
import {
  DEFAULT_FINANCIAL_POLICY,
  generateWorkspaceId,
  getActiveWorkspaceSnapshot,
  importWorkspace,
  subscribeWorkspaceStore,
  upsertWorkspace,
} from "@/lib/workspace-storage";
import type {
  FinancialPolicy,
  HederaAccountInspection,
  HederaEnvironment,
  OnboardingMode,
  OnboardingStep,
  TreasuryWorkspace,
  UnichainEnvironment,
} from "@/types/onboarding";

const DEMO_HEDERA_ACCOUNT = "0.0.4829100";

export function OnboardingFlow() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const isEditMode = searchParams.get("edit") === "1";
  const isNewMode = searchParams.get("new") === "1";
  const bypassRedirect = isEditMode || isNewMode;

  const activeWorkspace = useSyncExternalStore<TreasuryWorkspace | null | undefined>(
    subscribeWorkspaceStore,
    getActiveWorkspaceSnapshot,
    () => undefined
  );
  const { auth } = useWallets();
  const authNotice =
    !auth.session && searchParams.get("auth") === "failed"
      ? "Sign-in link expired or invalid. Request a new email link or use your wallet."
      : null;

  // Returning users on a new browser get their authorized workspaces back instead of repeating onboarding.
  useEffect(() => {
    if (activeWorkspace !== null || bypassRedirect || !auth.session) return;
    void apiRequest<TreasuryWorkspace[]>("/api/workspaces").then((res) => {
      if ("data" in res) res.data.forEach(upsertWorkspace);
    });
  }, [activeWorkspace, auth.session, bypassRedirect]);

  useEffect(() => {
    if (activeWorkspace && !bypassRedirect) {
      router.replace("/app/overview");
    }
  }, [activeWorkspace, bypassRedirect, router]);

  if (activeWorkspace === undefined || (activeWorkspace && !bypassRedirect)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-transparent font-manrope text-xs tracking-wide text-[#AFDDFF]/80">
        [ CHECKING_WORKSPACE_CONFIGURATION... ]
      </div>
    );
  }

  return (
    <OnboardingWizard
      key={isEditMode && activeWorkspace ? activeWorkspace.id : isNewMode ? "new" : "fresh"}
      initialWorkspace={isEditMode ? activeWorkspace : null}
      authNotice={authNotice}
    />
  );
}

function OnboardingWizard({
  initialWorkspace,
  authNotice,
}: {
  initialWorkspace: TreasuryWorkspace | null;
  authNotice: string | null;
}) {
  const router = useRouter();
  const {
    wallets,
    auth,
    accountChangeNotice,
    dismissAccountChangeNotice,
  } = useWallets();

  const [currentStep, setCurrentStep] = useState<OnboardingStep>(
    initialWorkspace ? 2 : 1
  );
  const [maxVisitedStep, setMaxVisitedStep] = useState<OnboardingStep>(
    initialWorkspace ? 2 : 1
  );
  const [mode, setMode] = useState<OnboardingMode>(
    initialWorkspace?.mode ?? "wallet"
  );

  const hederaEnvironment: HederaEnvironment =
    initialWorkspace?.environment ?? "testnet";
  const unichainEnvironment: UnichainEnvironment =
    initialWorkspace?.externalFundingEnvironment ?? "unichain-sepolia";

  const [hederaInspection, setHederaInspection] =
    useState<HederaAccountInspection | null>(null);

  const [workspaceId] = useState<string>(
    () => initialWorkspace?.id ?? generateWorkspaceId()
  );
  const [createdAt] = useState<string>(
    () => initialWorkspace?.createdAt ?? new Date().toISOString()
  );
  const [workspaceName, setWorkspaceName] = useState<string>(
    initialWorkspace?.name ?? "AXIOM Primary Treasury"
  );

  const [completeError, setCompleteError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [holdOnStepOne, setHoldOnStepOne] = useState(false);
  const [walletDialogOpen, setWalletDialogOpen] = useState(false);
  const [walletDialogTab, setWalletDialogTab] = useState<"hedera" | "evm">(
    "hedera"
  );

  const effectiveSettlementAccountId =
    mode === "demo" ? DEMO_HEDERA_ACCOUNT : wallets.hedera.accountId;

  const effectiveUnichainAddress =
    mode === "demo" ? null : wallets.evm.address;

  // Apply existing conservative policy defaults (zero automatic spending authority).
  const conservativePolicy = useMemo<FinancialPolicy>(
    () => ({
      ...(initialWorkspace?.policy ?? DEFAULT_FINANCIAL_POLICY),
      boundAccountId: effectiveSettlementAccountId ?? null,
    }),
    [effectiveSettlementAccountId, initialWorkspace?.policy]
  );

  const activeHederaInspection = useMemo(() => {
    if (!hederaInspection || !effectiveSettlementAccountId) return null;
    if (
      hederaInspection.accountId !== effectiveSettlementAccountId ||
      hederaInspection.network !== hederaEnvironment
    ) {
      return null;
    }
    return hederaInspection;
  }, [effectiveSettlementAccountId, hederaEnvironment, hederaInspection]);

  const isLiveHederaReady =
    wallets.hedera.connected &&
    wallets.hedera.status === "connected" &&
    Boolean(wallets.hedera.accountId) &&
    !wallets.hedera.error &&
    (wallets.hedera.network === null || wallets.hedera.network === hederaEnvironment) &&
    Boolean(auth.session) &&
    wallets.hedera.verifiedOwnership;

  const effectiveCurrentStep: OnboardingStep =
    mode === "wallet" && currentStep === 2 && !isLiveHederaReady
      ? 1
      : currentStep;

  const effectiveMaxVisitedStep: OnboardingStep =
    mode === "wallet" && !isLiveHederaReady ? 1 : maxVisitedStep;

  const canAccessStep = useCallback(
    (targetStep: OnboardingStep, demoOverride = false): boolean => {
      if (demoOverride || mode === "demo") return true;
      if (targetStep === 1) return true;
      return isLiveHederaReady;
    },
    [isLiveHederaReady, mode]
  );

  const goToStep = useCallback(
    (next: OnboardingStep, demoOverride = false) => {
      if (!canAccessStep(next, demoOverride)) return;
      setCurrentStep(next);
      setMaxVisitedStep((prev) => (next > prev ? next : prev));
    },
    [canAccessStep]
  );

  const refreshHederaInspection = useCallback(
    async (accountId: string, env: HederaEnvironment) => {
      if (mode === "demo") {
        setHederaInspection({
          accountId,
          network: env,
          status: "loading",
          existsOnNetwork: null,
          evmAddress: null,
          hbarBalance: null,
          usdcBalance: null,
          usdcAssociated: null,
          associatedTokenCount: null,
          otherTokens: [],
          fetchedAt: null,
          error: null,
        });
        await new Promise((r) => setTimeout(r, 200));
        setHederaInspection({
          accountId,
          network: env,
          status: "ready",
          existsOnNetwork: true,
          evmAddress: "0x000000000000000000000000000000000049af84",
          hbarBalance: "1,420.50",
          usdcBalance: "20.00",
          usdcAssociated: true,
          associatedTokenCount: 2,
          otherTokens: [],
          fetchedAt: new Date().toISOString(),
          error: null,
        });
        return;
      }

      setHederaInspection((prev) => ({
        accountId,
        network: env,
        status: "loading",
        existsOnNetwork: prev?.existsOnNetwork ?? null,
        evmAddress: prev?.evmAddress ?? null,
        hbarBalance: null,
        usdcBalance: null,
        usdcAssociated: null,
        associatedTokenCount: null,
        otherTokens: [],
        fetchedAt: null,
        error: null,
      }));
      const res = await inspectHederaAccount(accountId, env, { forceFresh: true });
      setHederaInspection(res);
    },
    [mode]
  );

  const workspaceValidationErrors = useMemo(() => {
    const errs: string[] = [];
    if (workspaceName.trim().length < 2) {
      errs.push("Workspace name must be at least 2 characters.");
    }
    if (!effectiveSettlementAccountId) {
      errs.push("Connect a Hedera wallet before creating your workspace.");
    }
    if (
      mode === "wallet" &&
      wallets.hedera.network &&
      wallets.hedera.network !== hederaEnvironment
    ) {
      errs.push(
        `Connected Hedera wallet is on ${wallets.hedera.network}, which mismatches ${hederaEnvironment}.`
      );
    }
    return errs;
  }, [
    effectiveSettlementAccountId,
    hederaEnvironment,
    mode,
    wallets.hedera.network,
    workspaceName,
  ]);

  function openWalletModal(tab: "hedera" | "evm" = "hedera") {
    setWalletDialogTab(tab);
    setWalletDialogOpen(true);
  }

  async function handleCompleteOnboarding() {
    if (!effectiveSettlementAccountId || workspaceValidationErrors.length > 0 || isSubmitting) {
      return;
    }
    setIsSubmitting(true);
    setCompleteError(null);
    try {
      const now = new Date().toISOString();
      const workspace: TreasuryWorkspace = {
        id: workspaceId,
        name: workspaceName.trim(),
        environment: hederaEnvironment,
        settlementNetwork: "hedera",
        settlementAccountId: effectiveSettlementAccountId,
        defaultSettlementAsset: initialWorkspace?.defaultSettlementAsset ?? "USDC",
        ...(effectiveUnichainAddress
          ? {
              externalFundingNetwork: "unichain",
              externalFundingEnvironment: unichainEnvironment,
              externalFundingAccountAddress: effectiveUnichainAddress,
            }
          : {}),
        displayCurrency: initialWorkspace?.displayCurrency ?? "USD",
        mode,
        policy: {
          ...conservativePolicy,
          boundAccountId: effectiveSettlementAccountId,
        },
        completedOnboarding: true,
        createdAt,
        updatedAt: now,
      };

      // Genuine workspaces must persist on the backend first (verified owner + authenticated session).
      if (mode === "wallet") {
        const res = await importWorkspace(workspace);
        if ("error" in res) {
          setCompleteError(res.error.message);
          return;
        }
        if (auth.session?.user.userId) {
          rememberServerWorkspaceId(auth.session.user.userId, workspace.id, res.data.workspace.id);
        }
      }
      upsertWorkspace(workspace);
      router.push("/app/overview");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <OnboardingLayout
      currentStep={effectiveCurrentStep}
      maxVisitedStep={effectiveMaxVisitedStep}
      mode={mode}
      wallets={wallets}
      onStepSelect={(step) => goToStep(step)}
      onOpenWalletDialog={() => openWalletModal("hedera")}
      onSwitchToWalletMode={() => {
        setMode("wallet");
        setWorkspaceName((prev) =>
          prev === "AXIOM Demo Treasury" ? "AXIOM Primary Treasury" : prev
        );
        setCurrentStep(1);
        setMaxVisitedStep(1);
        if (!wallets.hedera.connected) {
          openWalletModal("hedera");
        }
      }}
      accountChangeNotice={accountChangeNotice}
      authNotice={authNotice}
      onDismissAccountChangeNotice={dismissAccountChangeNotice}
    >
      {effectiveCurrentStep === 1 && (
        <ConnectWalletStep
          mode={mode}
          hederaEnvironment={hederaEnvironment}
          inspection={activeHederaInspection}
          manualHold={holdOnStepOne}
          onRefreshInspection={refreshHederaInspection}
          onOpenWalletDialog={openWalletModal}
          onSwitchToDemo={() => {
            setMode("demo");
            setWorkspaceName("AXIOM Demo Treasury");
            goToStep(2, true);
          }}
          onClearHold={() => setHoldOnStepOne(false)}
          onContinue={() => {
            setHoldOnStepOne(false);
            goToStep(2);
          }}
        />
      )}

      {effectiveCurrentStep === 2 && effectiveSettlementAccountId && (
        <CreateWorkspaceStep
          mode={mode}
          workspaceName={workspaceName}
          onNameChange={setWorkspaceName}
          hederaEnvironment={hederaEnvironment}
          settlementAccountId={effectiveSettlementAccountId}
          wallets={wallets}
          policy={conservativePolicy}
          validationErrors={workspaceValidationErrors}
          submitError={completeError}
          isSubmitting={isSubmitting}
          onBack={() => {
            setHoldOnStepOne(true);
            goToStep(1);
          }}
          onLaunch={() => void handleCompleteOnboarding()}
        />
      )}

      <WalletConnectionDialog
        open={walletDialogOpen}
        onOpenChange={setWalletDialogOpen}
        defaultTab={walletDialogTab}
        hederaOnly
        hederaEnvironment={hederaEnvironment}
        unichainEnvironment={unichainEnvironment}
        onConnected={(kind) => {
          if (kind === "hedera" || kind === "evm") {
            setWalletDialogOpen(false);
          }
        }}
      />
    </OnboardingLayout>
  );
}
