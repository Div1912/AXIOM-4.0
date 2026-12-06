"use client";

import { useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp, Copy, ExternalLink, Terminal } from "lucide-react";

export interface ModuleLabelEntry {
  id: string;
  number: string;
  approachable: string;
  official: string;
}

export const MODULE_LABEL_MAP: ModuleLabelEntry[] = [
  {
    id: "dynamic-liquidity-horizon",
    number: "01",
    approachable: "Liquidity Planning",
    official: "01 Dynamic Liquidity Horizon",
  },
  {
    id: "capability-qualification-engine",
    number: "02",
    approachable: "Strategy Feasibility",
    official: "02 Capability Qualification Engine",
  },
  {
    id: "adversarial-financial-digital-twin",
    number: "03",
    approachable: "Risk & Stress Testing",
    official: "03 Adversarial Financial Digital Twin",
  },
  {
    id: "objective-level-recovery-engine",
    number: "04",
    approachable: "Recovery Strategy",
    official: "04 Objective-Level Recovery Engine",
  },
  {
    id: "contextual-evidence-intelligence",
    number: "05",
    approachable: "Evidence Review",
    official: "05 Contextual Evidence Intelligence",
  },
  {
    id: "financial-debate-and-proof-engine",
    number: "06",
    approachable: "Independent Review",
    official: "06 Financial Debate and Proof Engine",
  },
  {
    id: "intelligence-portfolio-optimizer",
    number: "07",
    approachable: "Intelligence Value",
    official: "07 Intelligence Portfolio Optimizer",
  },
  {
    id: "decision-regret-engine",
    number: "08",
    approachable: "Decision Comparison",
    official: "08 Decision Regret Engine",
  },
  {
    id: "adaptive-financial-world-model",
    number: "09",
    approachable: "Learning & Calibration",
    official: "09 Adaptive Financial World Model",
  },
];

export function toApproachableModuleName(raw: string): string {
  const lower = raw.toLowerCase();
  for (const entry of MODULE_LABEL_MAP) {
    if (
      lower === entry.id ||
      lower.includes(entry.id) ||
      lower.includes(entry.official.slice(3).toLowerCase()) ||
      raw.startsWith(`${entry.number} `)
    ) {
      return entry.approachable;
    }
  }
  if (lower === "validate_objective") return "Objective Validation";
  if (lower === "load_treasury_context") return "Liquidity Context";
  return raw;
}

export function formatFriendlyErrorMessage(
  raw: string | null | undefined,
  context: "analysis" | "transaction" | "network" | "general" = "general"
): string {
  if (!raw) {
    if (context === "analysis") return "Analysis was interrupted. Retry analysis.";
    if (context === "transaction") return "Transaction confirmation is pending.";
    if (context === "network") return "Unable to verify live network state. Retry query.";
    return "Request could not be completed. Please try again.";
  }
  const lower = raw.toLowerCase();
  if (
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("aborted") ||
    lower.includes("failed to fetch") ||
    lower.includes("networkerror")
  ) {
    if (context === "analysis") {
      return "Analysis was interrupted before completion. Retry analysis to resume.";
    }
    if (context === "transaction") {
      return "Transaction confirmation is pending. Check execution status before retrying.";
    }
    return "Network verification timed out. Retry to fetch fresh state.";
  }
  if (lower.includes("unauthorized") || lower.includes("sign in")) {
    return "Your workspace session needs authentication. Sign in to continue.";
  }
  return raw;
}

export type PillTone = "neutral" | "ice" | "success" | "warn" | "danger";

const PILL_STYLES: Record<PillTone, string> = {
  neutral: "border-white/14 bg-white/[0.04] text-white/80",
  ice: "border-[#AFDDFF]/35 bg-[#AFDDFF]/10 text-[#AFDDFF]",
  success:
    "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]",
  warn: "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  danger:
    "border-[var(--axiom-danger)]/40 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
};

export function StatusPill({
  children,
  tone = "neutral",
  className = "",
}: {
  children: ReactNode;
  tone?: PillTone;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium leading-tight ${PILL_STYLES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function CopyableAddress({
  value,
  display,
  explorerUrl,
  label = "Copy address",
}: {
  value: string;
  display?: string;
  explorerUrl?: string | null;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);

  const shown =
    display ??
    (value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-6)}` : value);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures in restricted browser frames
    }
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <code
        title={value}
        className="font-mono-tabular text-xs text-white/90"
      >
        {shown}
      </code>
      <button
        type="button"
        onClick={() => void handleCopy()}
        aria-label={label}
        className="inline-flex h-6 w-6 items-center justify-center rounded-[4px] border border-white/12 bg-black/45 text-white/65 transition-colors hover:border-[#AFDDFF]/50 hover:text-[#AFDDFF]"
      >
        {copied ? (
          <Check className="h-3 w-3 text-[var(--axiom-success)]" />
        ) : (
          <Copy className="h-3 w-3" />
        )}
      </button>
      {explorerUrl && (
        <a
          href={explorerUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="View on explorer"
          className="inline-flex h-6 w-6 items-center justify-center rounded-[4px] border border-white/12 bg-black/45 text-white/65 transition-colors hover:border-[#AFDDFF]/50 hover:text-[#AFDDFF]"
        >
          <ExternalLink className="h-3 w-3" />
        </a>
      )}
    </span>
  );
}

export function TechnicalDisclosure({
  title = "Advanced Technical Details",
  subtitle,
  defaultOpen = false,
  children,
}: {
  title?: string;
  subtitle?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section className="rounded-[8px] border border-white/10 bg-[#0B0E11]/72 backdrop-blur-md">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.02]"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <Terminal className="h-4 w-4 shrink-0 text-[#AFDDFF]/80" />
          <div className="min-w-0">
            <div className="font-manrope text-xs font-medium text-white">
              {title}
            </div>
            {subtitle && (
              <div className="truncate text-[11px] text-[var(--axiom-ink-secondary)]">
                {subtitle}
              </div>
            )}
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF]">
          {open ? "Hide" : "Inspect"}
          {open ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </span>
      </button>

      {open && (
        <div className="space-y-3 border-t border-white/10 px-4 py-4">
          {children}
        </div>
      )}
    </section>
  );
}
