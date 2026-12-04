import {
  CheckCircle2,
  Loader2,
  ShieldAlert,
  Unplug,
  XCircle,
} from "lucide-react";
import type { ConnectionLifecycleStatus } from "@/types/onboarding";

interface ConnectionStatusProps {
  status: ConnectionLifecycleStatus;
  demo?: boolean;
  label?: string;
}

export function ConnectionStatus({
  status,
  demo = false,
  label,
}: ConnectionStatusProps) {
  if (demo) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] px-2.5 py-1 font-manrope text-[11px] font-medium text-[var(--axiom-warn)]">
        [ SIMULATED_DEMO ]
      </span>
    );
  }

  if (status === "connected") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] px-2.5 py-1 font-manrope text-[11px] font-medium text-[var(--axiom-accent)]">
        <CheckCircle2 className="h-3.5 w-3.5" />
        [ {label ?? "CONNECTED"} ]
      </span>
    );
  }

  if (status === "connecting") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-2.5 py-1 font-manrope text-[11px] font-medium text-[#AFDDFF]">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        [ {label ?? "CONNECTING"} ]
      </span>
    );
  }

  if (status === "rejected") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] px-2.5 py-1 font-manrope text-[11px] font-medium text-[var(--axiom-warn)]">
        <XCircle className="h-3.5 w-3.5" />
        [ {label ?? "REJECTED"} ]
      </span>
    );
  }

  if (status === "error") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] px-2.5 py-1 font-manrope text-[11px] font-medium text-[var(--axiom-danger)]">
        <ShieldAlert className="h-3.5 w-3.5" />
        [ {label ?? "ERROR"} ]
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/50 px-2.5 py-1 font-manrope text-[11px] text-white/70">
      <Unplug className="h-3.5 w-3.5" />
      [ {label ?? "DISCONNECTED"} ]
    </span>
  );
}
