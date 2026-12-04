import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Transaction History" };

export default function ActivityTransactionsPage() {
  return <ApplicationSectionView route="/app/activity/transactions" />;
}
