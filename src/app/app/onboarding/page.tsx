import { Suspense } from "react";
import type { Metadata } from "next";
import { OnboardingFlow } from "@/components/onboarding/steps/OnboardingFlow";

export const metadata: Metadata = {
  title: "Treasury Onboarding",
  description:
    "Connect your Hedera settlement wallet and optional Unichain capital source to initialize your AXIOM 4.0 treasury workspace.",
};

export default function OnboardingPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-transparent font-manrope text-xs tracking-wide text-[#AFDDFF]/80">
          [ LOADING_AXIOM_TREASURY_ONBOARDING... ]
        </div>
      }
    >
      <OnboardingFlow />
    </Suspense>
  );
}
