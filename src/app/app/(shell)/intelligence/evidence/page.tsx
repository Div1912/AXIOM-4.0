import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "EVSI Evidence & Probes" };

export default function IntelligenceEvidencePage() {
  return <ApplicationSectionView route="/app/intelligence/evidence" />;
}
