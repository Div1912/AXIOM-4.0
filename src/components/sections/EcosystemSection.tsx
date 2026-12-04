"use client";

import { useState } from "react";
import {
  HederaLogo,
  UniswapLogo,
  UnichainLogo,
  EnsLogo,
  X402Logo,
  SaucerSwapLogo,
} from "@/components/icons/BrandMarks";

const PROTOCOLS = [
  {
    id: "hedera",
    name: "Hedera",
    role: "Execution, destination USDC settlement, and HCS decision records",
    renderLogo: () => <HederaLogo className="text-[var(--axiom-ink)]" />,
  },
  {
    id: "uniswap",
    name: "Uniswap",
    role: "External liquidity discovery and executable cross-chain swap quotes",
    renderLogo: () => <UniswapLogo className="text-[var(--axiom-ink)]" />,
  },
  {
    id: "unichain",
    name: "Unichain",
    role: "Low-latency L2 external treasury capital sourcing",
    renderLogo: () => <UnichainLogo className="h-6 w-auto text-[var(--axiom-ink)]" />,
  },
  {
    id: "ens",
    name: "ENS",
    role: "ENSv2 evidence-provider discovery, authorization, and revocation",
    renderLogo: () => <EnsLogo className="text-[var(--axiom-ink)]" />,
  },
  {
    id: "x402",
    name: "x402",
    role: "Autonomous HTTP 402 micro-payments for EVSI-justified telemetry",
    renderLogo: () => <X402Logo className="h-5 w-auto text-[var(--axiom-ink)]" />,
  },
  {
    id: "saucerswap",
    name: "SaucerSwap",
    role: "Hedera-native DEX pools for local HBAR-to-USDC settlement",
    renderLogo: () => <SaucerSwapLogo className="text-[var(--axiom-ink)]" />,
  },
] as const;

export function EcosystemSection() {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const activeProtocol = PROTOCOLS.find((p) => p.id === hoveredId);

  return (
    <section
      id="ecosystem"
      aria-labelledby="ecosystem-heading"
      className="border-b border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] py-12 lg:py-14"
    >
      <div className="axiom-container">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
          <h2
            id="ecosystem-heading"
            className="font-mono-tabular text-xs font-semibold tracking-[0.12em] text-[var(--axiom-ink-secondary)] uppercase"
          >
            BUILT ON DECENTRALIZED INFRASTRUCTURE
          </h2>
          <p className="min-h-[1.25rem] text-xs font-mono-tabular text-[var(--axiom-accent)]">
            {activeProtocol
              ? `${activeProtocol.name}: ${activeProtocol.role}`
              : "Designed protocol integrations — hover or focus any network to inspect its role"}
          </p>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded border border-[var(--axiom-border)] bg-[var(--axiom-border)] sm:grid-cols-3 lg:grid-cols-6">
          {PROTOCOLS.map((protocol) => (
            <button
              key={protocol.id}
              type="button"
              onMouseEnter={() => setHoveredId(protocol.id)}
              onMouseLeave={() => setHoveredId(null)}
              onFocus={() => setHoveredId(protocol.id)}
              onBlur={() => setHoveredId(null)}
              className="group flex min-h-[84px] flex-col items-center justify-center bg-[var(--axiom-bg)] px-4 py-5 text-[var(--axiom-ink)] transition-colors hover:bg-[var(--axiom-surface)] focus-visible:z-10"
            >
              <div className="opacity-85 transition-opacity group-hover:opacity-100">
                {protocol.renderLogo()}
              </div>
              <span className="sr-only">
                {protocol.name}: {protocol.role}
              </span>
            </button>
          ))}
        </div>

        <p className="mt-4 text-xs text-[var(--axiom-ink-secondary)]">
          Integration architecture spans Hedera, Uniswap, Unichain, ENSv2, x402,
          and SaucerSwap. Protocol marks are used nominatively to indicate
          technical design targets and do not imply commercial endorsement.
        </p>
      </div>
    </section>
  );
}
