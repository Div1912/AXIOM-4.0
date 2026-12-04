import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Adversarial Digital Twin" };

export default function IntelligenceDigitalTwinPage() {
  return <ApplicationSectionView route="/app/intelligence/digital-twin" />;
}
