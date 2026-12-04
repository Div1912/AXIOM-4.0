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
  { step: 2, label: "Wallet", shortLabel: "Wallet" },
  { step: 3, label: "Hedera", shortLabel: "Hedera" },
  { step: 4, label: "Unichain", shortLabel: "Unichain" },
  { step: 5, label: "Workspace", shortLabel: "Workspace" },
  { step: 6, label: "Boundaries", shortLabel: "Policies" },
  { step: 7, label: "Review", shortLabel: "Review" },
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
                className={`flex w-full items-center gap-2 rounded-[4px] border px-2.5 py-2 text-left backdrop-blur-md transition-colors ${
                  isCurrent
                    ? "border-[#AFDDFF] bg-[#AFDDFF]/12 text-white"
                    : isCompleted
                      ? "border-[var(--axiom-accent-border)] bg-black/55 text-white hover:border-[#AFDDFF]/60"
                      : "border-white/10 bg-black/35 text-white/45"
                } ${canJump ? "cursor-pointer" : "cursor-default"}`}
              >
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[3px] font-manrope text-[11px] font-medium ${
                    isCurrent
                      ? "bg-[#AFDDFF] text-black"
                      : isCompleted
                        ? "border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]"
                        : "border border-white/15 text-white/55"
                  }`}
                >
                  {isCompleted ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    `0${item.step}`
                  )}
                </span>
                <span className="truncate font-manrope text-[12px]">
                  {item.shortLabel}
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      <div className="rounded-[4px] border border-white/10 bg-black/55 p-3 backdrop-blur-md lg:hidden">
        <div className="flex items-center justify-between font-manrope text-xs">
          <span className="text-[#AFDDFF]">STEP 0{currentStep} / 07</span>
          <span className="text-white">
            {ONBOARDING_STEPS[currentStep - 1]?.label}
          </span>
        </div>
        <div className="mt-2 grid grid-cols-7 gap-1">
          {ONBOARDING_STEPS.map((item) => (
            <div
              key={item.step}
              className={`h-1.5 rounded-[2px] ${
                item.step <= currentStep ? "bg-[#AFDDFF]" : "bg-white/15"
              }`}
            />
          ))}
        </div>
      </div>
    </nav>
  );
}
