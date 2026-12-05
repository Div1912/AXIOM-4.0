import type { Metadata } from "next";
import { ActivityAuditView } from "@/components/activity/ActivityAuditView";

export const metadata: Metadata = { title: "Transactions" };

export default function ActivityTransactionsPage() {
  return <ActivityAuditView activeTab="transactions" />;
}
