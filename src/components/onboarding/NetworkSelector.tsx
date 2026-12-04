import type { NetworkConfiguration } from "@/types/onboarding";

interface NetworkSelectorProps<T extends string> {
  label: string;
  value: T;
  options: Array<{
    value: T;
    config: NetworkConfiguration;
    badge?: string;
  }>;
  onChange: (next: T) => void;
  disabled?: boolean;
}

export function NetworkSelector<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: NetworkSelectorProps<T>) {
  return (
    <div>
      <div className="font-manrope text-[11px] tracking-[0.08em] text-[#AFDDFF]/85 uppercase">
        [ {label} ]
      </div>
      <div
        className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2"
        role="radiogroup"
        aria-label={label}
      >
        {options.map((opt) => {
          const active = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              onClick={() => onChange(opt.value)}
              className={`flex flex-col justify-between rounded-[4px] border p-4 text-left backdrop-blur-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                active
                  ? "border-[#AFDDFF] bg-[#AFDDFF]/10"
                  : "border-white/15 bg-black/45 hover:border-white/30"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-sm font-semibold text-white">
                  {opt.config.name}
                </span>
                <span
                  className={`rounded-[3px] px-2 py-0.5 font-manrope text-[10px] font-medium uppercase ${
                    opt.config.environment === "testnet"
                      ? "bg-[#AFDDFF] text-black"
                      : "border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 text-[#AFDDFF]"
                  }`}
                >
                  {opt.badge ?? opt.config.environment}
                </span>
              </div>
              <div className="mt-2 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                {opt.config.chainId} · USDC{" "}
                {opt.config.usdcAsset.identifier.slice(0, 14)}
                {opt.config.usdcAsset.identifier.length > 14 ? "..." : ""}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
