import type { ReactNode } from "react";
import type { Metadata } from "next";
import { ApplicationShell } from "@/components/app-shell/ApplicationShell";

export const metadata: Metadata = {
  title: {
    default: "Treasury Application | AXIOM",
    template: "%s | AXIOM",
  },
};

export default function AppShellGroupLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <ApplicationShell>{children}</ApplicationShell>;
}
