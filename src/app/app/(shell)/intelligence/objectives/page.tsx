import type { Metadata } from "next";
import { ObjectivesDirectoryView } from "@/components/intelligence/ObjectiveCreationForm";

export const metadata: Metadata = { title: "Financial Objectives" };

export default function IntelligenceObjectivesPage() {
  return <ObjectivesDirectoryView />;
}
