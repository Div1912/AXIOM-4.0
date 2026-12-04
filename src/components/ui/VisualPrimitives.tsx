"use client";

import { useEffect, useState, type ReactNode } from "react";
import { animate, useReducedMotion } from "motion/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Info } from "lucide-react";

/**
 * Smoothly interpolates displayed tabular figures on mount and value updates.
 */
export function AnimatedMetric({
  value,
  decimals = 2,
  prefix = "",
  suffix = "",
  className = "",
}: {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());
  const [display, setDisplay] = useState<number>(value);

  useEffect(() => {
    if (reduced) {
      return;
    }

    const controls = animate(display, value, {
      duration: 0.55,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (latest) => setDisplay(latest),
    });

    return () => controls.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, reduced]);

  const shown = reduced ? value : display;

  return (
    <span className={`font-mono-tabular ${className}`}>
      {prefix}
      {shown.toFixed(decimals)}
      {suffix}
    </span>
  );
}

/**
 * Compact Radix tooltip exposing deeper engineering context on demand
 * without inflating resting viewport text density.
 */
export function SpecTooltip({
  label = "Inspect technical detail",
  content,
  children,
}: {
  label?: string;
  content: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Tooltip.Provider delayDuration={180}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          {children ?? (
            <button
              type="button"
              aria-label={label}
              className="inline-flex h-6 w-6 items-center justify-center rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] transition-colors hover:border-[var(--axiom-border-strong)] hover:text-[var(--axiom-ink)]"
            >
              <Info className="h-3.5 w-3.5" />
            </button>
          )}
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            sideOffset={6}
            className="z-50 max-w-[280px] rounded-md border border-[var(--axiom-border-strong)] bg-[#0D0F10]/95 px-3 py-2 text-xs leading-relaxed text-[var(--axiom-ink)] backdrop-blur-md"
          >
            {content}
            <Tooltip.Arrow className="fill-[#3C4340]" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
