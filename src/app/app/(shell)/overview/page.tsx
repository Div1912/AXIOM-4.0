import type { Metadata } from "next";
import { TreasuryOverviewDashboard } from "@/components/overview/TreasuryOverviewDashboard";

export const metadata: Metadata = { title: "Treasury Overview" };

export default function OverviewPage() {
  return <TreasuryOverviewDashboard />;
}
