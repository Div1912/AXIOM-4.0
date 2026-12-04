import { Suspense } from "react";
import type { Metadata } from "next";
import { StrategyLabView } from "@/components/intelligence/StrategyLabView";

export const metadata: Metadata = { title: "Strategy Lab" };

export default function IntelligenceStrategiesPage() {
  return (
    <Suspense fallback={null}>
      <StrategyLabView />
    </Suspense>
  );
}
