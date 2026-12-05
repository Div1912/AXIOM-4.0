import { Suspense } from "react";
import type { Metadata } from "next";
import { TreasuryManagementView } from "@/components/treasury/TreasuryManagementView";

export const metadata: Metadata = { title: "Treasury Obligations" };

export default function TreasuryObligationsPage() {
  return (
    <Suspense fallback={null}>
      <TreasuryManagementView defaultTab="obligations" />
    </Suspense>
  );
}
