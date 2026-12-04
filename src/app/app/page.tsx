import { Suspense } from "react";
import type { Metadata } from "next";
import { SiteHeader } from "@/components/chrome/SiteHeader";
import { SiteFooter } from "@/components/chrome/SiteFooter";
import { AppWorkspaceClient } from "@/components/workspace/AppWorkspaceClient";

export const metadata: Metadata = {
  title: "Treasury Workspace Simulation",
  description:
    "Interactive deterministic treasury liquidity simulation for AXIOM 4.0 across Hedera, SaucerSwap, Uniswap, Unichain, ENSv2, and x402.",
};

export default function AppPage() {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--axiom-bg)]">
      <SiteHeader />
      <Suspense
        fallback={
          <main className="flex-1 py-16">
            <div className="axiom-container font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
              Loading AXIOM simulation workspace...
            </div>
          </main>
        }
      >
        <AppWorkspaceClient />
      </Suspense>
      <SiteFooter />
    </div>
  );
}
