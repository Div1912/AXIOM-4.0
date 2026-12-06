"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, ChevronDown, ChevronUp, RotateCcw } from "lucide-react";
import { formatFriendlyErrorMessage } from "@/components/ui/TechnicalDisclosure";

export function CompactLoadingSkeleton({
  rows = 3,
  label = "Loading data...",
}: {
  rows?: number;
  label?: string;
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className="space-y-2.5 rounded-[8px] border border-white/10 bg-[#0B0E11]/72 p-4"
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-3.5 rounded-[3px] bg-white/[0.08] motion-safe:animate-pulse"
          style={{ width: i === rows - 1 ? "68%" : "100%" }}
        />
      ))}
    </div>
  );
}

export function CompactEmptyState({
  icon,
  message,
  actionLabel,
  actionHref,
  onAction,
}: {
  icon: ReactNode;
  message: string;
  actionLabel?: string;
  actionHref?: string;
  onAction?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-dashed border-white/12 bg-black/30 px-4 py-5 text-xs">
      <div className="flex items-center gap-2.5 text-[var(--axiom-ink-secondary)]">
        <span className="shrink-0 text-[#AFDDFF]">{icon}</span>
        <span>{message}</span>
      </div>
      {actionLabel && actionHref && (
        <Link
          href={actionHref}
          className="inline-flex min-h-[34px] items-center rounded-[5px] border border-white/14 bg-black/50 px-3 font-manrope font-medium text-[#AFDDFF] transition-colors hover:border-[#AFDDFF]/60"
        >
          {actionLabel}
        </Link>
      )}
      {actionLabel && !actionHref && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="inline-flex min-h-[34px] items-center rounded-[5px] border border-white/14 bg-black/50 px-3 font-manrope font-medium text-[#AFDDFF] transition-colors hover:border-[#AFDDFF]/60"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function CompactErrorBanner({
  title,
  message,
  technicalDetail,
  onRetry,
  actionLabel,
  actionHref,
  errorContext = "general",
}: {
  title: string;
  message: string;
  technicalDetail?: string | null;
  onRetry?: () => void;
  actionLabel?: string;
  actionHref?: string;
  errorContext?: "analysis" | "transaction" | "network" | "general";
}) {
  const [expanded, setExpanded] = useState(false);
  const friendlyMessage = formatFriendlyErrorMessage(message, errorContext);
  const effectiveTechnical =
    technicalDetail ?? (friendlyMessage !== message ? message : null);

  return (
    <div
      role="alert"
      className="rounded-[8px] border border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)] px-4 py-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5 text-white">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--axiom-danger)]" />
          <div className="min-w-0">
            <span className="font-medium text-white">{title}</span>
            <span className="ml-1.5 text-white/80">{friendlyMessage}</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {effectiveTechnical && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex min-h-[30px] items-center gap-1 rounded-[4px] border border-white/14 bg-black/45 px-2.5 font-manrope text-[11px] text-white/75 transition-colors hover:text-white"
            >
              Details
              {expanded ? (
                <ChevronUp className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
            </button>
          )}
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex min-h-[30px] items-center gap-1.5 rounded-[4px] border border-white/18 bg-black/55 px-2.5 font-manrope text-[11px] font-medium text-white transition-colors hover:border-[#AFDDFF]/60"
            >
              <RotateCcw className="h-3 w-3" />
              Retry
            </button>
          )}
          {actionLabel && actionHref && (
            <Link
              href={actionHref}
              className="inline-flex min-h-[30px] items-center rounded-[4px] border border-white/18 bg-black/55 px-2.5 font-manrope text-[11px] font-medium text-[#AFDDFF] transition-colors hover:border-[#AFDDFF]/60"
            >
              {actionLabel}
            </Link>
          )}
        </div>
      </div>

      {expanded && effectiveTechnical && (
        <div className="mt-2.5 border-t border-white/10 pt-2 font-mono-tabular text-[11px] text-white/75">
          {effectiveTechnical}
        </div>
      )}
    </div>
  );
}
