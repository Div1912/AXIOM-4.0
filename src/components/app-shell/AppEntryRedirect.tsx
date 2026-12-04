"use client";

import { useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";

export function AppEntryRedirect() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const view = searchParams.get("view");

  useEffect(() => {
    router.replace(view === "activity" ? "/app/activity" : "/app/overview");
  }, [router, view]);

  return (
    <div className="px-6 py-12 font-mono-tabular text-xs text-[#AFDDFF]/80">
      [ OPENING_WORKSPACE... ]
    </div>
  );
}
