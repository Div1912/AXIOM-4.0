import { Suspense } from "react";
import type { Metadata } from "next";
import { DigitalTwinView } from "@/components/intelligence/DigitalTwinView";

export const metadata: Metadata = { title: "Digital Twin" };

export default function IntelligenceDigitalTwinPage() {
  return (
    <Suspense fallback={null}>
      <DigitalTwinView />
    </Suspense>
  );
}
