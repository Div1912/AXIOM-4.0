import { Suspense } from "react";
import type { Metadata } from "next";
import { ExecutionWorkspaceView } from "@/components/activity/ExecutionWorkspaceView";

export const metadata: Metadata = { title: "Execution" };

export default function ActivityExecutionPage() {
  return (
    <Suspense fallback={null}>
      <ExecutionWorkspaceView />
    </Suspense>
  );
}
