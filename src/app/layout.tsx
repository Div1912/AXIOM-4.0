import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Manrope, Space_Grotesk } from "next/font/google";
import { MotionProvider } from "@/components/providers/MotionProvider";
import { LenisProvider } from "@/components/providers/LenisProvider";
import { GlobalVideoBackdrop } from "@/components/chrome/GlobalVideoBackdrop";
import "lenis/dist/lenis.css";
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

const manrope = Manrope({
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
  variable: "--font-manrope",
});

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
};

export const metadata: Metadata = {
  title: {
    default: "AXIOM — Predictive & Adaptive Cross-Chain Financial Intelligence",
    template: "%s | AXIOM",
  },
  description:
    "AXIOM is an autonomous financial intelligence agent for high-stakes, deadline-constrained cross-chain treasury liquidity management across Hedera, Uniswap, Unichain, ENSv2, x402, and SaucerSwap.",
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
      className={`${spaceGrotesk.variable} ${geistSans.variable} ${geistMono.variable} ${manrope.variable}`}
    >
      <head>
        <link
          href="https://db.onlinewebfonts.com/c/ca3d10781128664daddf89bf2e2d1305?family=Graphik+LCG+Regular+Regular"
          rel="stylesheet"
        />
      </head>
      <body className="relative min-h-screen bg-[#000000] text-[var(--axiom-ink)] antialiased selection:bg-[#AFDDFF]/25 selection:text-white">
        <MotionProvider>
          <LenisProvider>
            <GlobalVideoBackdrop />
            <a href="#top" className="axiom-skip-link">
              Skip to content
            </a>
            <div className="relative z-10">{children}</div>
          </LenisProvider>
        </MotionProvider>
      </body>
    </html>
  );
}
