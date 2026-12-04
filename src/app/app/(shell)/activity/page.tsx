import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Activity & Records" };

export default function ActivityPage() {
  return <ApplicationSectionView route="/app/activity" />;
}
