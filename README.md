# AXIOM — Predictive & Adaptive Cross-Chain Financial Intelligence

Production landing page and interactive treasury intelligence simulation for **AXIOM 4.0**.

## Stack

- **Framework:** Next.js 16 (App Router) + TypeScript
- **Styling:** Tailwind CSS v4 with tokenized `:root` design variables (`Space Grotesk`, `Geist`, `Geist Mono`)
- **Motion & Accessibility:** `motion/react` (`MotionConfig reducedMotion="user"`), Radix UI (`Dialog`, `Tabs`, `Accordion`)
- **Charts & Diagrams:** TradingView `lightweight-charts` v5 + custom interactive SVG schematics + `lucide-react`

## Architecture Overview

- `/` — Twelve-section landing experience covering:
  1. Sticky Navigation & Accessible Mobile Drawer
  2. Split Hero with Interactive Decision Topology Visualizer
  3. Decentralized Infrastructure Integration Strip (Hedera, Uniswap, Unichain, ENS, x402, SaucerSwap)
  4. Fragmented Capital Problem Dossier
  5. Convergent Financial Reasoning Solution
  6. Interactive Treasury Simulation Workspace (100 USDC Hedera obligation, 3 strategies, 4 market/evidence scenarios, Lightweight Charts balance trajectory)
  7. Nine Intelligence Systems Architecture (`01`–`09` grouped across Foresight, Reasoning, Execution & Recovery, Learning)
  8. Eight-Stage Decision Lifecycle Timeline
  9. Three-Layer Cross-Chain Infrastructure & Pathway Flow
  10. Deterministic Security & Example Policy Boundary Simulator
  11. Final Call to Action
  12. Multi-column Footer
- `/app` — Standalone Treasury Workspace Simulation & Simulated HCS Activity Log
- `/docs` — Technical Architecture & EVSI Specification Reference

## Local Development

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Production Verification

```bash
npx tsc --noEmit
npm run lint
npm run build
npm run start
```

> All treasury balances, quotes, and HCS decision logs shown in the workspace are deterministic simulations designed for architectural demonstration. No private keys, wallet approvals, or automated transactions are initiated on the landing site.
