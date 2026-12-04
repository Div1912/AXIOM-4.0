import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Execution Runs" };

export default function ActivityExecutionPage() {
  return <ApplicationSectionView route="/app/activity/execution" />;
}
