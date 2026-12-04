"use client";

import { Check } from "lucide-react";
import type { OnboardingStep } from "@/types/onboarding";

export interface StepDefinition {
  step: OnboardingStep;
  label: string;
  shortLabel: string;
}

export const ONBOARDING_STEPS: StepDefinition[] = [
  { step: 1, label: "Welcome", shortLabel: "Welcome" },
  { step: 2, label: "Wallet Connection", shortLabel: "Wallet" },
  { step: 3, label: "Hedera Settlement", shortLabel: "Hedera" },
  { step: 4, label: "Unichain Capital", shortLabel: "Unichain" },
  { step: 5, label: "Treasury Workspace", shortLabel: "Workspace" },
  { step: 6, label: "Financial Authority", shortLabel: "Policies" },
  { step: 7, label: "Review & Complete", shortLabel: "Review" },
];

interface OnboardingStepperProps {
  currentStep: OnboardingStep;
  maxVisitedStep: OnboardingStep;
  onStepSelect?: (step: OnboardingStep) => void;
}

export function OnboardingStepper({
  currentStep,
  maxVisitedStep,
  onStepSelect,
}: OnboardingStepperProps) {
  return (
    <nav aria-label="Onboarding progress" className="w-full">
      {/* Desktop horizontal stepper matching landing page numbered nav language */}
      <ol className="hidden grid-cols-7 gap-2 lg:grid">
        {ONBOARDING_STEPS.map((item) => {
          const isCurrent = item.step === currentStep;
          const isCompleted = item.step < currentStep;
          const canJump =
            Boolean(onStepSelect) &&
            item.step <= maxVisitedStep &&
            item.step !== currentStep;

          return (
            <li key={item.step}>
              <button
                type="button"
                disabled={!canJump}
                onClick={() => canJump && onStepSelect?.(item.step)}
                aria-current={isCurrent ? "step" : undefined}
                className={`flex w-full items-center gap-2 rounded-[4px] border px-3 py-2.5 text-left backdrop-blur-md transition-colors ${
                  isCurrent
                    ? "border-[#AFDDFF] bg-[#AFDDFF]/12 text-white"
                    : isCompleted
                      ? "border-[var(--axiom-accent-border)] bg-black/60 text-white hover:border-[#AFDDFF]/60"
                      : "border-white/10 bg-black/40 text-white/50"
                } ${canJump ? "cursor-pointer" : "cursor-default"}`}
              >
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[3px] font-manrope text-[11px] font-medium ${
                    isCurrent
                      ? "bg-[#AFDDFF] text-black"
                      : isCompleted
                        ? "border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]"
                        : "border border-white/15 text-white/60"
                  }`}
                >
                  {isCompleted ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    `0${item.step}`
                  )}
                </span>
                <span className="truncate font-manrope text-[12px] tracking-tight">
                  {item.shortLabel}
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      {/* Mobile / Tablet compact progress bar */}
      <div className="rounded-[4px] border border-white/10 bg-black/60 p-3 backdrop-blur-md lg:hidden">
        <div className="flex items-center justify-between font-manrope text-xs">
          <span className="text-[#AFDDFF]">
            0{currentStep}. // STEP 0{currentStep} OF 07
          </span>
          <span className="text-white">
            {ONBOARDING_STEPS[currentStep - 1]?.label}
          </span>
        </div>
        <div className="mt-2 grid grid-cols-7 gap-1">
          {ONBOARDING_STEPS.map((item) => {
            const active = item.step <= currentStep;
            return (
              <div
                key={item.step}
                className={`h-1.5 rounded-[2px] ${
                  active ? "bg-[#AFDDFF]" : "bg-white/15"
                }`}
              />
            );
          })}
        </div>
      </div>
    </nav>
  );
}
