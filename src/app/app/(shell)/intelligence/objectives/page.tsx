import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Financial Objectives" };

export default function IntelligenceObjectivesPage() {
  return <ApplicationSectionView route="/app/intelligence/objectives" />;
}
