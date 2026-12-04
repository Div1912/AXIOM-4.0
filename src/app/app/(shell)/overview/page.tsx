import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Treasury Overview" };

export default function OverviewPage() {
  return <ApplicationSectionView route="/app/overview" />;
}
