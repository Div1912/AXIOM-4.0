import type { Metadata } from "next";
import { ActivityAuditView } from "@/components/activity/ActivityAuditView";

export const metadata: Metadata = { title: "Audit Trail" };

export default function ActivityAuditPage() {
  return <ActivityAuditView activeTab="audit" />;
}
