import { Suspense } from "react";
import type { Metadata } from "next";
import { TreasuryManagementView } from "@/components/treasury/TreasuryManagementView";

export const metadata: Metadata = { title: "Treasury Assets" };

export default function TreasuryAssetsPage() {
  return (
    <Suspense fallback={null}>
      <TreasuryManagementView defaultTab="assets" />
    </Suspense>
  );
}
