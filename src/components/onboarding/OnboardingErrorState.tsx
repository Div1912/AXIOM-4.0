import { AlertTriangle, RotateCcw } from "lucide-react";

interface OnboardingErrorStateProps {
  title: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  secondaryAction?: {
    label: string;
    onClick: () => void;
  };
  onDismiss?: () => void;
}

export function OnboardingErrorState({
  title,
  message,
  onRetry,
  retryLabel = "Retry",
  secondaryAction,
  onDismiss,
}: OnboardingErrorStateProps) {
  return (
    <div
      role="alert"
      className="rounded-[4px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] p-4 text-sm backdrop-blur-md"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--axiom-danger)]" />
        <div className="min-w-0 flex-1">
          <div className="font-display text-sm font-semibold text-white">
            {title}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-white/75">
            {message}
          </p>
          {(onRetry || secondaryAction || onDismiss) && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[3px] border border-white/20 bg-black/60 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF] hover:text-[#AFDDFF]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {retryLabel}
                </button>
              )}
              {secondaryAction && (
                <button
                  type="button"
                  onClick={secondaryAction.onClick}
                  className="inline-flex min-h-[34px] items-center rounded-[3px] border border-white/15 bg-black/45 px-3 font-manrope text-xs font-medium text-white/80 transition-colors hover:text-white"
                >
                  {secondaryAction.label}
                </button>
              )}
              {onDismiss && (
                <button
                  type="button"
                  onClick={onDismiss}
                  className="inline-flex min-h-[34px] items-center px-2 font-manrope text-xs text-white/65 hover:text-white"
                >
                  Dismiss
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
