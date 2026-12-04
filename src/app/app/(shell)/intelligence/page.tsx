import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Intelligence Workspace" };

export default function IntelligencePage() {
  return <ApplicationSectionView route="/app/intelligence" />;
}
