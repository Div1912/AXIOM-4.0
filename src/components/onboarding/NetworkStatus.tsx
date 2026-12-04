import { AlertTriangle, Globe } from "lucide-react";

interface NetworkStatusProps {
  networkName: string;
  environment: "testnet" | "mainnet";
  mismatch?: boolean;
  mismatchLabel?: string;
}

export function NetworkStatus({
  networkName,
  environment,
  mismatch = false,
  mismatchLabel,
}: NetworkStatusProps) {
  if (mismatch) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] px-2.5 py-1 font-mono-tabular text-[11px] font-semibold text-[var(--axiom-warn)]">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        {mismatchLabel ?? `MISMATCH: ${networkName}`}
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 font-mono-tabular text-[11px] font-medium ${
        environment === "mainnet"
          ? "border-[#AFDDFF]/45 bg-[#AFDDFF]/12 text-[#AFDDFF]"
          : "border-white/15 bg-black/50 text-white"
      }`}
    >
      <Globe className="h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
      {networkName}
    </span>
  );
}
