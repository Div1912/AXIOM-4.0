import { Suspense } from "react";
import type { Metadata } from "next";
import { TreasuryManagementView } from "@/components/treasury/TreasuryManagementView";

export const metadata: Metadata = { title: "Treasury Wallets" };

export default function TreasuryWalletsPage() {
  return (
    <Suspense fallback={null}>
      <TreasuryManagementView defaultTab="wallets" />
    </Suspense>
  );
}
