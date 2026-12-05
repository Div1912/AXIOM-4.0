"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, ChevronDown, ChevronUp, RotateCcw } from "lucide-react";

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
      className="space-y-2 rounded-[4px] border border-white/10 bg-black/35 p-3.5"
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-3.5 animate-pulse rounded-[2px] bg-white/10"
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
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-dashed border-white/12 bg-black/35 px-4 py-4 text-xs">
      <div className="flex items-center gap-2 text-[var(--axiom-ink-secondary)]">
        <span className="shrink-0 text-[#AFDDFF]">{icon}</span>
        <span>{message}</span>
      </div>
      {actionLabel && actionHref && (
        <Link
          href={actionHref}
          className="inline-flex items-center rounded-[4px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope font-medium text-[#AFDDFF] hover:border-[#AFDDFF]/60"
        >
          {actionLabel}
        </Link>
      )}
      {actionLabel && !actionHref && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="inline-flex items-center rounded-[4px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope font-medium text-[#AFDDFF] hover:border-[#AFDDFF]/60"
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
}: {
  title: string;
  message: string;
  technicalDetail?: string | null;
  onRetry?: () => void;
  actionLabel?: string;
  actionHref?: string;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      role="alert"
      className="rounded-[5px] border border-[var(--axiom-danger)]/40 bg-[var(--axiom-danger-dim)] px-4 py-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2 text-white">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-danger)]" />
          <span className="font-medium">{title}:</span>
          <span className="truncate text-white/85">{message}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {technicalDetail && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 rounded-[3px] border border-white/15 bg-black/50 px-2 py-1 font-mono-tabular text-[10px] text-white/75 hover:text-white"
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
              className="inline-flex items-center gap-1 rounded-[3px] border border-white/20 bg-black/60 px-2.5 py-1 font-manrope text-[11px] font-medium text-white hover:border-[#AFDDFF]/60"
            >
              <RotateCcw className="h-3 w-3" />
              Retry
            </button>
          )}
          {actionLabel && actionHref && (
            <Link
              href={actionHref}
              className="inline-flex items-center rounded-[3px] border border-white/20 bg-black/60 px-2.5 py-1 font-manrope text-[11px] font-medium text-[#AFDDFF] hover:border-[#AFDDFF]/60"
            >
              {actionLabel}
            </Link>
          )}
        </div>
      </div>

      {expanded && technicalDetail && (
        <div className="mt-2 border-t border-white/10 pt-1.5 font-mono-tabular text-[11px] text-white/75">
          {technicalDetail}
        </div>
      )}
    </div>
  );
}
