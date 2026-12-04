import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Strategy Synthesizer" };

export default function IntelligenceStrategiesPage() {
  return <ApplicationSectionView route="/app/intelligence/strategies" />;
}
