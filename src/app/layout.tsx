import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Space_Grotesk } from "next/font/google";
import { MotionProvider } from "@/components/providers/MotionProvider";
import "./globals.css";

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  display: "swap",
  variable: "--font-space-grotesk",
});

const geistSans = Geist({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-geist-sans",
});

const geistMono = Geist_Mono({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-geist-mono",
});

export const viewport: Viewport = {
  themeColor: "#0D0F10",
  colorScheme: "dark",
};

export const metadata: Metadata = {
  title: {
    default: "AXIOM — Predictive & Adaptive Cross-Chain Financial Intelligence",
    template: "%s | AXIOM",
  },
  description:
    "AXIOM 4.0 is an autonomous financial intelligence agent for high-stakes, deadline-constrained cross-chain treasury liquidity management across Hedera, Uniswap, Unichain, ENSv2, x402, and SaucerSwap.",
  keywords: [
    "AXIOM",
    "autonomous financial intelligence",
    "cross-chain treasury liquidity",
    "Hedera",
    "Uniswap",
    "Unichain",
    "ENSv2",
    "x402",
    "SaucerSwap",
    "EVSI",
    "neuro-symbolic reasoning",
  ],
  openGraph: {
    title: "AXIOM — Predictive & Adaptive Cross-Chain Financial Intelligence",
    description:
      "Capital is decentralized. Intelligence shouldn't be fragmented. Autonomous treasury reasoning under uncertainty with verifiable HCS records.",
    type: "website",
    locale: "en_US",
    siteName: "AXIOM",
  },
  twitter: {
    card: "summary_large_image",
    title: "AXIOM — Autonomous Cross-Chain Financial Intelligence",
    description:
      "Anticipate obligations, acquire EVSI-justified evidence, challenge every strategy, and settle within deterministic boundaries.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${spaceGrotesk.variable} ${geistSans.variable} ${geistMono.variable}`}
    >
      <body className="min-h-screen bg-[var(--axiom-bg)] text-[var(--axiom-ink)] antialiased selection:bg-[#D0F59A]/25 selection:text-[#F5F5F2]">
        <a href="#top" className="axiom-skip-link">
          Skip to content
        </a>
        <MotionProvider>{children}</MotionProvider>
      </body>
    </html>
  );
}
