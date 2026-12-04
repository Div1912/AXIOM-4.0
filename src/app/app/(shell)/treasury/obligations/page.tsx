import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Treasury Obligations" };

export default function TreasuryObligationsPage() {
  return <ApplicationSectionView route="/app/treasury/obligations" />;
}
