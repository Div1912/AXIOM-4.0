import type { Metadata } from "next";
import { ActivityAuditView } from "@/components/activity/ActivityAuditView";

export const metadata: Metadata = { title: "Activity" };

export default function ActivityPage() {
  return <ActivityAuditView activeTab="all" />;
}
