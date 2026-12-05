import { Suspense } from "react";
import type { Metadata } from "next";
import { TrustCenterView } from "@/components/trust/TrustCenterView";

export const metadata: Metadata = { title: "Trust Center" };

export default function TrustCenterPage() {
  return (
    <Suspense fallback={null}>
      <TrustCenterView />
    </Suspense>
  );
}
