import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Treasury Assets" };

export default function TreasuryAssetsPage() {
  return <ApplicationSectionView route="/app/treasury/assets" />;
}
