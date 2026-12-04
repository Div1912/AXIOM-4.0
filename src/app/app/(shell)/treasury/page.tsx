import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Treasury Management" };

export default function TreasuryPage() {
  return <ApplicationSectionView route="/app/treasury" />;
}
