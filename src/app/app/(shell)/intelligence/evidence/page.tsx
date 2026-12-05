import { Suspense } from "react";
import type { Metadata } from "next";
import { TrustCenterView } from "@/components/trust/TrustCenterView";

export const metadata: Metadata = { title: "EVSI Evidence & Probes" };

export default function IntelligenceEvidencePage() {
  return (
    <Suspense fallback={null}>
      <TrustCenterView defaultTab="evidence" intelligenceNav />
    </Suspense>
  );
}
