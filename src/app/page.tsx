import { SiteHeader } from "@/components/chrome/SiteHeader";
import { SiteFooter } from "@/components/chrome/SiteFooter";
import { HeroSection } from "@/components/sections/HeroSection";
import { EcosystemSection } from "@/components/sections/EcosystemSection";
import { ProblemSection } from "@/components/sections/ProblemSection";
import { SolutionSection } from "@/components/sections/SolutionSection";
import { SimulationWorkspace } from "@/components/sections/SimulationWorkspace";
import { ArchitectureSection } from "@/components/sections/ArchitectureSection";
import { LifecycleTimelineSection } from "@/components/sections/LifecycleTimelineSection";
import { CrossChainSection } from "@/components/sections/CrossChainSection";
import { SecuritySection } from "@/components/sections/SecuritySection";
import { FinalCtaSection } from "@/components/sections/FinalCtaSection";

export default function HomePage() {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--axiom-bg)]">
      {/* Section 01: Navigation */}
      <SiteHeader />

      <main className="flex-1">
        {/* Section 02: Hero */}
        <HeroSection />

        {/* Section 03: Ecosystem Infrastructure */}
        <EcosystemSection />

        {/* Section 04: The Problem */}
        <ProblemSection />

        {/* Section 05: The AXIOM Solution */}
        <SolutionSection />

        {/* Section 06: Intelligence in Action */}
        <SimulationWorkspace />

        {/* Section 07: Intelligence Architecture (9 Modules) */}
        <ArchitectureSection />

        {/* Section 08: How AXIOM Works (8 Stages) */}
        <LifecycleTimelineSection />

        {/* Section 09: Cross-Chain Infrastructure */}
        <CrossChainSection />

        {/* Section 10: Security and Accountability */}
        <SecuritySection />

        {/* Section 11: Final Call to Action */}
        <FinalCtaSection />
      </main>

      {/* Section 12: Footer */}
      <SiteFooter />
    </div>
  );
}
