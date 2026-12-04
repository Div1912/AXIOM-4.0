import type { Metadata } from "next";
import { ApplicationSectionView } from "@/components/app-shell/PageScaffold";

export const metadata: Metadata = { title: "Trust Center" };

export default function TrustCenterPage() {
  return <ApplicationSectionView route="/app/trust" />;
}
