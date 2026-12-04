import { Suspense } from "react";
import type { Metadata } from "next";
import { AgentIntelligenceWorkspace } from "@/components/intelligence/AgentIntelligenceWorkspace";

export const metadata: Metadata = { title: "Intelligence Workspace" };

export default function IntelligencePage() {
  return (
    <Suspense fallback={null}>
      <AgentIntelligenceWorkspace />
    </Suspense>
  );
}
