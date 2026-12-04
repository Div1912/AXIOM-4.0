import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Workspace Settings" };

export default function SettingsPage() {
  return <ApplicationSectionView route="/app/settings" />;
}
