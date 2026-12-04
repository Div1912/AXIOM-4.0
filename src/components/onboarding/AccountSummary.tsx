"use client";

import { useState } from "react";
import { Check, Copy, ExternalLink, ShieldCheck } from "lucide-react";
import { ConnectionStatus } from "@/components/onboarding/ConnectionStatus";
import { NetworkStatus } from "@/components/onboarding/NetworkStatus";
import type { ConnectionLifecycleStatus } from "@/types/onboarding";

interface AccountSummaryProps {
  title: string;
  accountIdentifier: string;
  walletName: string;
  networkName: string;
  environment: "testnet" | "mainnet";
  status: ConnectionLifecycleStatus;
  demo?: boolean;
  verified?: boolean;
  explorerUrl?: string;
  networkMismatch?: boolean;
  onDisconnect?: () => void;
  metrics?: Array<{
    label: string;
    value: string;
    accent?: boolean;
    muted?: boolean;
  }>;
}

export function AccountSummary({
  title,
  accountIdentifier,
  walletName,
  networkName,
  environment,
  status,
  demo = false,
  verified = false,
  explorerUrl,
  networkMismatch = false,
  onDisconnect,
  metrics = [],
}: AccountSummaryProps) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(accountIdentifier);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  }

  return (
    <div className="rounded-[4px] border border-white/15 bg-black/55 p-4 backdrop-blur-md sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-3.5">
        <div>
          <div className="font-manrope text-[11px] tracking-[0.06em] text-[#AFDDFF]/85">
            [ {title} ]
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span className="font-mono-tabular text-base font-bold text-white break-all">
              {accountIdentifier}
            </span>
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Copy account identifier"
              className="inline-flex h-7 w-7 items-center justify-center rounded-[3px] border border-white/15 bg-black/60 text-white/70 transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-[var(--axiom-accent)]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
            {explorerUrl && (
              <a
                href={explorerUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Inspect account in block explorer"
                className="inline-flex h-7 w-7 items-center justify-center rounded-[3px] border border-white/15 bg-black/60 text-white/70 transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-[var(--axiom-ink-secondary)]">
            <span>Provider: {walletName}</span>
            {verified && (
              <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[var(--axiom-accent)]">
                <ShieldCheck className="h-3.5 w-3.5" />
                Ownership Verified
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <NetworkStatus
            networkName={networkName}
            environment={environment}
            mismatch={networkMismatch}
          />
          <ConnectionStatus status={status} demo={demo} />
          {onDisconnect && !demo && (
            <button
              type="button"
              onClick={onDisconnect}
              className="inline-flex min-h-[28px] items-center rounded-[3px] border border-white/15 bg-black/60 px-2.5 font-manrope text-[11px] text-white/75 transition-colors hover:border-[var(--axiom-danger)]/60 hover:text-[var(--axiom-danger)]"
            >
              DISCONNECT
            </button>
          )}
        </div>
      </div>

      {metrics.length > 0 && (
        <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {metrics.map((metric) => (
            <div
              key={metric.label}
              className="rounded-[3px] border border-white/10 bg-[#121515]/80 px-3 py-2.5"
            >
              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                {metric.label}
              </div>
              <div
                className={`mt-1 font-mono-tabular text-sm font-semibold ${
                  metric.accent
                    ? "text-[var(--axiom-accent)]"
                    : metric.muted
                      ? "text-[var(--axiom-ink-secondary)]"
                      : "text-white"
                }`}
              >
                {metric.value}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
