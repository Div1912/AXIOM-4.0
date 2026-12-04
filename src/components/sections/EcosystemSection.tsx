"use client";

import { useState } from "react";
import { ScrollHorizonLine } from "@/components/motion/ScrollReveal";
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

const REEL_CYCLE = [...PROTOCOLS, ...PROTOCOLS];

export function EcosystemSection() {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const activeProtocol = PROTOCOLS.find((p) => p.id === hoveredId);

  const renderReelHalf = (isClone: boolean) => (
    <div className="flex shrink-0" aria-hidden={isClone || undefined}>
      {REEL_CYCLE.map((protocol, idx) => (
        <button
          key={`${isClone ? "clone" : "primary"}-${idx}-${protocol.id}`}
          type="button"
          tabIndex={isClone || idx >= PROTOCOLS.length ? -1 : 0}
          onMouseEnter={() => setHoveredId(protocol.id)}
          onMouseLeave={() => setHoveredId(null)}
          onFocus={() => setHoveredId(protocol.id)}
          onBlur={() => setHoveredId(null)}
          className="group flex min-h-[88px] w-[200px] shrink-0 flex-col items-center justify-center border-r border-[var(--axiom-border)] bg-transparent px-4 py-5 text-[var(--axiom-ink)] transition-colors hover:bg-[#171A1B]/80 focus-visible:z-10 sm:w-[240px]"
        >
          <div className="opacity-85 transition-opacity group-hover:opacity-100">
            {protocol.renderLogo()}
          </div>
          {!isClone && idx < PROTOCOLS.length && (
            <span className="sr-only">
              {protocol.name}: {protocol.role}
            </span>
          )}
        </button>
      ))}
    </div>
  );

  return (
    <section
      id="ecosystem"
      aria-labelledby="ecosystem-heading"
      className="axiom-glass-section-alt relative border-b border-[var(--axiom-border)] py-12 lg:py-14"
    >
      <ScrollHorizonLine className="absolute top-0 left-0 right-0" />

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
      </div>

      {/* Edge-to-Edge Full-Screen Cinematic Reel */}
      <div className="axiom-reel relative mt-6 w-full overflow-hidden border-y border-[var(--axiom-border)] bg-[#0D0F10]/65">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 bg-gradient-to-r from-[#0D0F10]/85 to-transparent sm:w-20"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 bg-gradient-to-l from-[#0D0F10]/85 to-transparent sm:w-20"
        />

        <div className="axiom-reel-track">
          {renderReelHalf(false)}
          {renderReelHalf(true)}
        </div>
      </div>

      <div className="axiom-container">
        <p className="mt-4 text-xs text-[var(--axiom-ink-secondary)]">
          Integration architecture spans Hedera, Uniswap, Unichain, ENSv2, x402,
          and SaucerSwap. Protocol marks are used nominatively to indicate
          technical design targets and do not imply commercial endorsement.
        </p>
      </div>
    </section>
  );
}
