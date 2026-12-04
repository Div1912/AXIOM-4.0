import type { ReactNode } from "react";
import { WalletProvider } from "@/components/providers/WalletProvider";

export default function AppSectionLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <WalletProvider>{children}</WalletProvider>;
}
