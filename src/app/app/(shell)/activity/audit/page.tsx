import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "HCS Audit Trail" };

export default function ActivityAuditPage() {
  return <ApplicationSectionView route="/app/activity/audit" />;
}
