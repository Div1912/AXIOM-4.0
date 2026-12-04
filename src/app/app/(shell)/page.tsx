import { Suspense } from "react";
import { AppEntryRedirect } from "@/components/app-shell/AppEntryRedirect";

export default function AppEntryPage() {
  return (
    <Suspense fallback={null}>
      <AppEntryRedirect />
    </Suspense>
  );
}
