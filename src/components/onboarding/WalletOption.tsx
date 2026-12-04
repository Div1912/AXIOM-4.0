import type { ReactNode } from "react";
import { ExternalLink, Loader2 } from "lucide-react";

interface WalletOptionProps {
  name: string;
  description: string;
  networkTag: string;
  icon: ReactNode;
  statusLabel: string;
  available: boolean;
  connecting?: boolean;
  disabled?: boolean;
  onConnect?: () => void;
  installUrl?: string;
  installLabel?: string;
}

export function WalletOption({
  name,
  description,
  networkTag,
  icon,
  statusLabel,
  available,
  connecting = false,
  disabled = false,
  onConnect,
  installUrl,
  installLabel = "Install",
}: WalletOptionProps) {
  return (
    <div className="flex flex-col justify-between gap-3 rounded-[4px] border border-white/12 bg-black/50 p-3.5 backdrop-blur-sm transition-colors hover:border-[#AFDDFF]/45 sm:flex-row sm:items-center">
      <div className="flex min-w-0 items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[3px] border border-white/15 bg-black/60">
          {icon}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-display text-sm font-semibold text-white">
              {name}
            </span>
            <span className="rounded-[3px] border border-white/15 bg-white/[0.04] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
              {networkTag}
            </span>
            <span
              className={`font-manrope text-[10px] font-medium ${
                available
                  ? "text-[#AFDDFF]"
                  : "text-[var(--axiom-ink-secondary)]"
              }`}
            >
              [ {statusLabel} ]
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
            {description}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {available && onConnect ? (
          <button
            type="button"
            disabled={disabled || connecting}
            onClick={onConnect}
            className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-[3px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {connecting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                CONNECTING...
              </>
            ) : (
              "CONNECT"
            )}
          </button>
        ) : installUrl ? (
          <a
            href={installUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-[3px] border border-white/15 bg-black/60 px-3.5 font-manrope text-xs text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
          >
            {installLabel}
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        ) : (
          <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
            Unavailable
          </span>
        )}
      </div>
    </div>
  );
}
