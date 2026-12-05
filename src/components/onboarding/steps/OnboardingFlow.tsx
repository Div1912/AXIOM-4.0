"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useWallets } from "@/components/providers/WalletProvider";
import { FinancialPolicyForm } from "@/components/onboarding/FinancialPolicyForm";
import { OnboardingLayout } from "@/components/onboarding/OnboardingLayout";
import { OnboardingReview } from "@/components/onboarding/OnboardingReview";
import { TreasuryConfigurationForm } from "@/components/onboarding/TreasuryConfigurationForm";
import { WalletConnectionDialog } from "@/components/onboarding/WalletConnectionDialog";
import { HederaSetupStep } from "@/components/onboarding/steps/HederaSetupStep";
import { UnichainSetupStep } from "@/components/onboarding/steps/UnichainSetupStep";
import { WalletStep } from "@/components/onboarding/steps/WalletStep";
import { WelcomeStep } from "@/components/onboarding/steps/WelcomeStep";
import { apiRequest } from "@/lib/supabase";
import { inspectHederaAccount } from "@/lib/wallets/hedera-mirror";
import { inspectUnichainAccount } from "@/lib/wallets/unichain-rpc";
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
  TreasuryConfigurationDraft,
  TreasuryWorkspace,
  UnichainAccountInspection,
  UnichainEnvironment,
} from "@/types/onboarding";

const DEMO_HEDERA_ACCOUNT = "0.0.4829100";
const DEMO_UNICHAIN_ADDRESS = "0x71C9A4E2F3B1084D00E93B52A7D491B8C9029A4E";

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
    clearEvmError,
  } = useWallets();

  const [currentStep, setCurrentStep] = useState<OnboardingStep>(
    initialWorkspace ? 7 : 1
  );
  const [maxVisitedStep, setMaxVisitedStep] = useState<OnboardingStep>(
    initialWorkspace ? 7 : 1
  );
  const [mode, setMode] = useState<OnboardingMode>(
    initialWorkspace?.mode ?? "wallet"
  );

  const [hederaEnvironment, setHederaEnvironment] = useState<HederaEnvironment>(
    initialWorkspace?.environment ?? "testnet"
  );
  const [unichainEnvironment, setUnichainEnvironment] =
    useState<UnichainEnvironment>(
      initialWorkspace?.externalFundingEnvironment ?? "unichain-sepolia"
    );
  const [unichainSkipped, setUnichainSkipped] = useState(
    initialWorkspace ? !initialWorkspace.externalFundingAccountAddress : false
  );

  const [hederaInspection, setHederaInspection] =
    useState<HederaAccountInspection | null>(null);
  const [unichainInspection, setUnichainInspection] =
    useState<UnichainAccountInspection | null>(null);

  const [workspaceId] = useState<string>(
    () => initialWorkspace?.id ?? generateWorkspaceId()
  );
  const [createdAt] = useState<string>(
    () => initialWorkspace?.createdAt ?? new Date().toISOString()
  );
  const [workspaceDraft, setWorkspaceDraft] =
    useState<TreasuryConfigurationDraft>(() =>
      initialWorkspace
        ? {
            name: initialWorkspace.name,
            defaultSettlementAsset: initialWorkspace.defaultSettlementAsset,
            displayCurrency: initialWorkspace.displayCurrency,
          }
        : {
            name: "AXIOM Primary Treasury",
            defaultSettlementAsset: "USDC",
            displayCurrency: "USD",
          }
    );

  const [policyDraft, setPolicyDraft] = useState<FinancialPolicy>(() =>
    initialWorkspace?.policy
      ? { ...initialWorkspace.policy }
      : { ...DEFAULT_FINANCIAL_POLICY }
  );

  const [completeError, setCompleteError] = useState<string | null>(null);
  const [walletDialogOpen, setWalletDialogOpen] = useState(false);
  const [walletDialogTab, setWalletDialogTab] = useState<"hedera" | "evm">(
    "hedera"
  );

  const effectiveSettlementAccountId =
    mode === "demo" ? DEMO_HEDERA_ACCOUNT : wallets.hedera.accountId;

  const effectiveUnichainAddress =
    mode === "demo"
      ? unichainSkipped
        ? null
        : DEMO_UNICHAIN_ADDRESS
      : unichainSkipped
        ? null
        : wallets.evm.address;

  // Derived policy resets authorization-sensitive fields automatically if connected Hedera account changes (Acceptance Test 10)
  const effectivePolicy = useMemo<FinancialPolicy>(() => {
    if (
      effectiveSettlementAccountId &&
      policyDraft.boundAccountId &&
      policyDraft.boundAccountId !== effectiveSettlementAccountId
    ) {
      return {
        ...DEFAULT_FINANCIAL_POLICY,
        boundAccountId: effectiveSettlementAccountId,
      };
    }
    return {
      ...policyDraft,
      boundAccountId:
        effectiveSettlementAccountId ?? policyDraft.boundAccountId,
    };
  }, [effectiveSettlementAccountId, policyDraft]);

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

  const activeUnichainInspection = useMemo(() => {
    if (!unichainInspection || !effectiveUnichainAddress) return null;
    if (
      unichainInspection.address.toLowerCase() !==
        effectiveUnichainAddress.toLowerCase() ||
      unichainInspection.network !== unichainEnvironment
    ) {
      return null;
    }
    return unichainInspection;
  }, [effectiveUnichainAddress, unichainEnvironment, unichainInspection]);

  const isLiveHederaReady =
    wallets.hedera.connected &&
    wallets.hedera.status === "connected" &&
    Boolean(wallets.hedera.accountId) &&
    !wallets.hedera.error;

  const hasLiveEvmFailure =
    wallets.evm.status === "connecting" ||
    wallets.evm.status === "error" ||
    wallets.evm.status === "rejected" ||
    Boolean(wallets.evm.error);

  let effectiveCurrentStep: OnboardingStep = currentStep;
  if (mode === "wallet") {
    if (!isLiveHederaReady && effectiveCurrentStep >= 3) {
      effectiveCurrentStep = 2;
    } else if (
      isLiveHederaReady &&
      wallets.hedera.network !== null &&
      wallets.hedera.network !== hederaEnvironment &&
      effectiveCurrentStep >= 4
    ) {
      effectiveCurrentStep = 3;
    } else if (
      isLiveHederaReady &&
      !unichainSkipped &&
      (hasLiveEvmFailure || !wallets.evm.connected) &&
      effectiveCurrentStep >= 5
    ) {
      effectiveCurrentStep = 4;
    }
  }

  let effectiveMaxVisitedStep: OnboardingStep = maxVisitedStep;
  if (mode === "wallet") {
    if (!isLiveHederaReady) {
      effectiveMaxVisitedStep = effectiveCurrentStep === 1 ? 1 : 2;
    } else if (
      wallets.hedera.network !== null &&
      wallets.hedera.network !== hederaEnvironment
    ) {
      effectiveMaxVisitedStep = (
        maxVisitedStep > 3 ? 3 : maxVisitedStep
      ) as OnboardingStep;
    } else if (
      !unichainSkipped &&
      (hasLiveEvmFailure || !wallets.evm.connected)
    ) {
      effectiveMaxVisitedStep = (
        maxVisitedStep > 4 ? 4 : maxVisitedStep
      ) as OnboardingStep;
    }
  }

  const canAccessStep = useCallback(
    (
      targetStep: OnboardingStep,
      overrides?: {
        demoMode?: boolean;
        hederaJustConnected?: boolean;
        unichainJustSkipped?: boolean;
        clearEvmFailure?: boolean;
      }
    ): boolean => {
      if (overrides?.demoMode || mode === "demo") return true;
      if (targetStep === 1) return true;

      const hederaOk = overrides?.hederaJustConnected || isLiveHederaReady;
      if (!hederaOk) return false;

      const evmFailed = overrides?.clearEvmFailure ? false : hasLiveEvmFailure;
      const evmSkipped = overrides?.unichainJustSkipped || unichainSkipped;

      if (targetStep >= 3 && !evmSkipped && evmFailed) {
        return false;
      }
      if (
        targetStep >= 4 &&
        !overrides?.hederaJustConnected &&
        wallets.hedera.network !== null &&
        wallets.hedera.network !== hederaEnvironment
      ) {
        return false;
      }
      if (
        targetStep >= 5 &&
        !evmSkipped &&
        (evmFailed || !wallets.evm.connected)
      ) {
        return false;
      }
      return true;
    },
    [
      hasLiveEvmFailure,
      hederaEnvironment,
      isLiveHederaReady,
      mode,
      unichainSkipped,
      wallets.evm.connected,
      wallets.hedera.network,
    ]
  );

  const goToStep = useCallback(
    (
      next: OnboardingStep,
      overrides?: {
        demoMode?: boolean;
        hederaJustConnected?: boolean;
        unichainJustSkipped?: boolean;
        clearEvmFailure?: boolean;
      }
    ) => {
      if (!canAccessStep(next, overrides)) return;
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
        await new Promise((r) => setTimeout(r, 220));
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
      const res = await inspectHederaAccount(accountId, env);
      setHederaInspection(res);
    },
    [mode]
  );

  const refreshUnichainInspection = useCallback(
    async (address: string, env: UnichainEnvironment) => {
      if (mode === "demo") {
        setUnichainInspection({
          address,
          network: env,
          status: "loading",
          nativeEthBalance: null,
          usdcBalance: null,
          fetchedAt: null,
          error: null,
        });
        await new Promise((r) => setTimeout(r, 200));
        setUnichainInspection({
          address,
          network: env,
          status: "ready",
          nativeEthBalance: "0.45",
          usdcBalance: "240.00",
          fetchedAt: new Date().toISOString(),
          error: null,
        });
        return;
      }

      setUnichainInspection({
        address,
        network: env,
        status: "loading",
        nativeEthBalance: null,
        usdcBalance: null,
        fetchedAt: null,
        error: null,
      });
      const res = await inspectUnichainAccount(address, env);
      setUnichainInspection(res);
    },
    [mode]
  );

  const workspaceValidationErrors = useMemo(() => {
    const errs: string[] = [];
    if (workspaceDraft.name.trim().length < 2) {
      errs.push("Treasury name must be at least 2 characters.");
    }
    if (!effectiveSettlementAccountId) {
      errs.push(
        "A Hedera settlement account is required. Return to Step 02/03 to connect a Hedera wallet."
      );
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
    workspaceDraft.name,
  ]);

  const policyValidationErrors = useMemo(() => {
    const errs: string[] = [];
    if (
      !Number.isFinite(effectivePolicy.maxPerOperationUsdc) ||
      effectivePolicy.maxPerOperationUsdc <= 0
    ) {
      errs.push("Maximum spend per operation must be greater than 0 USDC.");
    }
    if (
      !Number.isFinite(effectivePolicy.maxDailySpendUsdc) ||
      effectivePolicy.maxDailySpendUsdc < effectivePolicy.maxPerOperationUsdc
    ) {
      errs.push(
        "Maximum daily spend must be greater than or equal to per-operation max."
      );
    }
    if (
      !Number.isFinite(effectivePolicy.maxIntelligenceBudgetUsdc) ||
      effectivePolicy.maxIntelligenceBudgetUsdc < 0
    ) {
      errs.push("Intelligence budget cannot be negative.");
    }
    if (effectivePolicy.allowedOperations.length === 0) {
      errs.push("Select at least one allowed operation preference.");
    }
    return errs;
  }, [effectivePolicy]);

  function openWalletModal(tab: "hedera" | "evm" = "hedera") {
    setWalletDialogTab(tab);
    setWalletDialogOpen(true);
  }

  async function handleCompleteOnboarding() {
    if (!effectiveSettlementAccountId) return;
    const now = new Date().toISOString();
    const workspace: TreasuryWorkspace = {
      id: workspaceId,
      name: workspaceDraft.name.trim(),
      environment: hederaEnvironment,
      settlementNetwork: "hedera",
      settlementAccountId: effectiveSettlementAccountId,
      defaultSettlementAsset: workspaceDraft.defaultSettlementAsset,
      ...(effectiveUnichainAddress
        ? {
            externalFundingNetwork: "unichain",
            externalFundingEnvironment: unichainEnvironment,
            externalFundingAccountAddress: effectiveUnichainAddress,
          }
        : {}),
      displayCurrency: workspaceDraft.displayCurrency,
      mode,
      policy: {
        ...effectivePolicy,
        boundAccountId: effectiveSettlementAccountId,
      },
      completedOnboarding: true,
      createdAt,
      updatedAt: now,
    };

    // Genuine workspaces are created server-side first (verified owner only); local records migrate with them.
    if (mode === "wallet") {
      setCompleteError(null);
      const res = await importWorkspace(workspace);
      if ("error" in res) return setCompleteError(res.error.message);
      if (auth.session?.user.userId) {
        rememberServerWorkspaceId(auth.session.user.userId, workspace.id, res.data.workspace.id);
      }
    }
    upsertWorkspace(workspace);
    router.push("/app/overview");
  }

  return (
    <OnboardingLayout
      currentStep={effectiveCurrentStep}
      maxVisitedStep={effectiveMaxVisitedStep}
      mode={mode}
      wallets={wallets}
      onStepSelect={(step) => goToStep(step)}
      onOpenWalletDialog={() =>
        openWalletModal(effectiveCurrentStep === 4 ? "evm" : "hedera")
      }
      onSwitchToWalletMode={() => {
        setMode("wallet");
        setWorkspaceDraft((prev) => ({
          ...prev,
          name:
            prev.name === "AXIOM Demo Treasury"
              ? "AXIOM Primary Treasury"
              : prev.name,
        }));
        setCurrentStep(1);
        setMaxVisitedStep(isLiveHederaReady ? 2 : 1);
        if (!isLiveHederaReady) {
          openWalletModal("hedera");
        }
      }}
      accountChangeNotice={accountChangeNotice}
      authNotice={authNotice}
      onDismissAccountChangeNotice={dismissAccountChangeNotice}
    >
      {effectiveCurrentStep === 1 && (
        <WelcomeStep
          onConnectWallet={() => {
            setMode("wallet");
            setWorkspaceDraft((prev) => ({
              ...prev,
              name:
                prev.name === "AXIOM Demo Treasury"
                  ? "AXIOM Primary Treasury"
                  : prev.name,
            }));
            if (isLiveHederaReady) {
              goToStep(2);
            } else {
              setCurrentStep(1);
              setMaxVisitedStep(1);
              openWalletModal("hedera");
            }
          }}
          onExploreDemo={() => {
            setMode("demo");
            setWorkspaceDraft((prev) => ({
              ...prev,
              name: "AXIOM Demo Treasury",
            }));
            goToStep(2, { demoMode: true });
          }}
        />
      )}

      {effectiveCurrentStep === 2 && (
        <WalletStep
          mode={mode}
          hederaEnvironment={hederaEnvironment}
          unichainEnvironment={unichainEnvironment}
          onOpenWalletDialog={(tab) => openWalletModal(tab ?? "hedera")}
          onSwitchToDemo={() => {
            setMode("demo");
            setWorkspaceDraft((prev) => ({
              ...prev,
              name: "AXIOM Demo Treasury",
            }));
          }}
          onBack={() => goToStep(1)}
          onContinue={() => goToStep(3)}
        />
      )}

      {effectiveCurrentStep === 3 && (
        <HederaSetupStep
          mode={mode}
          hederaEnvironment={hederaEnvironment}
          onEnvironmentChange={(nextEnv) => {
            setHederaEnvironment(nextEnv);
            setHederaInspection(null);
          }}
          inspection={activeHederaInspection}
          onRefreshInspection={refreshHederaInspection}
          onOpenWalletDialog={() => openWalletModal("hedera")}
          onConnectEvm={() => openWalletModal("evm")}
          onBack={() => goToStep(2)}
          onContinue={() => goToStep(4)}
        />
      )}

      {effectiveCurrentStep === 4 && (
        <UnichainSetupStep
          mode={mode}
          unichainEnvironment={unichainEnvironment}
          onEnvironmentChange={(nextEnv) => {
            setUnichainEnvironment(nextEnv);
            setUnichainInspection(null);
          }}
          unichainSkipped={unichainSkipped}
          inspection={activeUnichainInspection}
          onRefreshInspection={refreshUnichainInspection}
          onOpenWalletDialog={() => {
            setUnichainSkipped(false);
            openWalletModal("evm");
          }}
          onSkip={() => {
            clearEvmError();
            setUnichainSkipped(true);
            setPolicyDraft((prev) => ({
              ...prev,
              allowCrossChainFunding: false,
              allowedExecutionNetworks: ["hedera"],
            }));
            goToStep(5, {
              unichainJustSkipped: true,
              clearEvmFailure: true,
            });
          }}
          onBack={() => goToStep(3)}
          onContinue={() => {
            setUnichainSkipped(!effectiveUnichainAddress);
            goToStep(5);
          }}
        />
      )}

      {effectiveCurrentStep === 5 && (
        <TreasuryConfigurationForm
          workspaceId={workspaceId}
          draft={workspaceDraft}
          onChange={setWorkspaceDraft}
          hederaEnvironment={hederaEnvironment}
          settlementAccountId={effectiveSettlementAccountId}
          unichainEnvironment={unichainEnvironment}
          externalFundingAddress={effectiveUnichainAddress}
          unichainSkipped={unichainSkipped}
          mode={mode}
          validationErrors={workspaceValidationErrors}
          onBack={() => goToStep(4)}
          onContinue={() => {
            if (workspaceValidationErrors.length === 0) {
              goToStep(6);
            }
          }}
        />
      )}

      {effectiveCurrentStep === 6 && (
        <FinancialPolicyForm
          policy={effectivePolicy}
          onChange={(next) =>
            setPolicyDraft({
              ...next,
              boundAccountId: effectiveSettlementAccountId,
            })
          }
          unichainConnected={Boolean(effectiveUnichainAddress)}
          validationErrors={policyValidationErrors}
          onBack={() => goToStep(5)}
          onContinue={() => {
            if (policyValidationErrors.length === 0) {
              goToStep(7);
            }
          }}
        />
      )}

      {effectiveCurrentStep === 7 && effectiveSettlementAccountId && (
        <OnboardingReview
          workspaceId={workspaceId}
          mode={mode}
          wallets={wallets}
          hederaEnvironment={hederaEnvironment}
          settlementAccountId={effectiveSettlementAccountId}
          unichainEnvironment={unichainEnvironment}
          externalFundingAddress={effectiveUnichainAddress}
          unichainSkipped={unichainSkipped}
          workspaceDraft={workspaceDraft}
          policy={effectivePolicy}
          onEditStep={(step) => goToStep(step)}
          onBack={() => goToStep(6)}
          error={completeError}
          onComplete={() => void handleCompleteOnboarding()}
        />
      )}

      <WalletConnectionDialog
        open={walletDialogOpen}
        onOpenChange={setWalletDialogOpen}
        defaultTab={walletDialogTab}
        hederaEnvironment={hederaEnvironment}
        unichainEnvironment={unichainEnvironment}
        onConnected={(kind) => {
          if (kind === "hedera") {
            setWalletDialogOpen(false);
            if (effectiveCurrentStep === 1) {
              goToStep(2, { hederaJustConnected: true });
            }
          } else if (kind === "evm") {
            setUnichainSkipped(false);
            if (effectiveCurrentStep >= 2 || isLiveHederaReady) {
              setWalletDialogOpen(false);
            }
          }
        }}
      />
    </OnboardingLayout>
  );
}
