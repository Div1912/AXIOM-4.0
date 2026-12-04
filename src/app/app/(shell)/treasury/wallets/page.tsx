import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Connected Wallets" };

export default function TreasuryWalletsPage() {
  return <ApplicationSectionView route="/app/treasury/wallets" />;
}
