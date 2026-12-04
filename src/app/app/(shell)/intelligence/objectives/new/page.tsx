import { Suspense } from "react";
import type { Metadata } from "next";
import { ObjectiveCreationForm } from "@/components/intelligence/ObjectiveCreationForm";

export const metadata: Metadata = { title: "New Objective" };

export default function NewObjectivePage() {
  return (
    <Suspense fallback={null}>
      <ObjectiveCreationForm />
    </Suspense>
  );
}
