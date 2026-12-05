# AXIOM

**Predictive and Adaptive Cross-Chain Financial Intelligence Agent**  
*Anticipate. Challenge. Recover. Improve.*

AXIOM is an autonomous DeFi treasury agent system designed to help treasury operators obtain the right liquidity, on the right network, before a financial deadline. It combines financial planning, uncertainty analysis, evidence acquisition, independent verification, and adaptive execution within explicit policy boundaries.

Hedera serves as the primary settlement network, Uniswap on Unichain provides access to external liquidity, ENS supports provider identity and authorization, and x402 enables economically justified information purchases.

- **Project Focus:** ETHGlobal Agentic Markets — Smartest DeFi Agent
- **Development Status:** **AXIOM 4.0 is under active development.** The application frontend (Phases 03.01–03.13) and automated CI/CD checks are implemented. Backend orchestration services, live protocol execution adapters, autonomous signing, and comparative intelligence benchmarks are planned for Phase 04 and require independent implementation and verification.

---

## Contents

1. [Problem](#1-problem)
2. [Solution](#2-solution)
3. [Use Case](#3-use-case)
4. [How AXIOM Works](#4-how-axiom-works)
5. [System Architecture](#5-system-architecture)
6. [Intelligence Modules](#6-intelligence-modules)
7. [Financial Intelligence](#7-financial-intelligence)
8. [Technology and Ecosystem](#8-technology-and-ecosystem)
9. [Application Overview & Routes](#9-application-overview--routes)
10. [Project Root Structure](#10-project-root-structure)
11. [Getting Started](#11-getting-started)
12. [CI/CD Pipeline](#12-cicd-pipeline)
13. [Security and Verification](#13-security-and-verification)
14. [Validation and Development Status](#14-validation-and-development-status)
15. [Project Vision & License](#project-vision--license)

---

## 1. Problem

Treasuries operated by DAOs, Web3 companies, and institutional DeFi teams often hold capital across multiple blockchain networks. However, an operational obligation frequently requires a **specific asset on a specific network within a hard deadline**—for instance, sufficient total treasury value across chains yet insufficient USDC on Hedera for an upcoming settlement.

Three core challenges make this difficult:

1. **Fragmented liquidity:** Capital held on external networks cannot immediately satisfy a Hedera payment obligation.
2. **Financial uncertainty:** Swap prices, pool depth, gas and bridge fees, evidence quality, and cross-chain transfer delivery times can shift prior to settlement.
3. **Rigid automation:** Fixed workflows may execute individual transactions cleanly on one leg without adapting when downstream legs become infeasible under the remaining deadline.

A treasury operator must decide which capital sources to mobilize, when to act, whether purchasing market or relay evidence is worth its cost, and how to recover safely if a leg delays or fails.

---

## 2. Solution

AXIOM converts a financial objective into a **constrained financial decision problem** rather than a static transaction sequence.

The operator defines the settlement asset, target balance, destination account, deadline, and strict spending/slippage limits. Within those limits, AXIOM is designed to:

- Discover eligible local and external capital without commingling balances across networks.
- Construct and rank competing funding strategies (local, cross-chain, or mixed).
- Quantify uncertainty and purchase evidence only when its expected decision value exceeds cost.
- Stress-test candidates and pass deterministic policy checks prior to human or delegated authorization.
- Verify settlement on the destination network and reconcile committed capital before considering any follow-up action.

> **Core Innovation:** AXIOM optimizes both the financial execution decision and the economic cost of acquiring the intelligence needed to make that decision.

---

## 3. Use Case

### Emergency Treasury Liquidity *(Illustrative Scenario)*

A treasury requires **100 USDC** in its Hedera settlement account within **10 minutes** while currently holding **20 USDC** on Hedera:

| Parameter | Illustrative Value |
| :--- | :--- |
| Required Hedera settlement balance | `100 USDC` |
| Existing Hedera USDC | `20 USDC` |
| Funding gap | `80 USDC` |
| Hedera HBAR inventory | `$120` equivalent |
| External Unichain inventory | `$150` equivalent |
| Deadline | `10 minutes` |

*All figures above are illustrative scenario inputs, not live balances or executable quotes.*

### Candidate Strategies

- **Strategy A — Local Funding:** Convert approved Hedera assets into USDC using SaucerSwap or another supported local Hedera venue.
- **Strategy B — External Funding:** Source capital via Uniswap on Unichain, swap into a supported transfer asset (such as USDT0), route across a verified transfer corridor to Hedera, and convert into USDC if required. *(Note: Uniswap executes the source DEX swap, not cross-chain bridging.)*
- **Strategy C — Mixed Funding:** Combine local and external liquidity (e.g., `30 USDC` locally plus `50 USDC` externally) bounded by live executable quotes and policy caps.

### The Intelligence Decision

An external route may carry a lower quoted fee yet higher variance in transfer finality. AXIOM evaluates whether purchasing delivery or liquidity probe telemetry via EVSI can plausibly improve route selection enough to justify its cost and time delay. Once any transfer initiates, AXIOM tracks committed vs. in-flight capital so funds are never double-spent.

**Success Condition:** The designated Hedera settlement account holds at least `100` eligible USDC before the deadline with verified destination credit and zero policy violations.

---

## 4. How AXIOM Works

AXIOM operates across an adaptive eight-stage decision lifecycle:

1. **Anticipate:** Identify upcoming payment obligations and projected settlement deficits.
2. **Observe:** Retrieve network balances, quotes, deadlines, and workspace policies.
3. **Investigate:** Detect material information gaps and evaluate information purchases via EVSI.
4. **Construct:** Synthesize feasible strategies from qualified operations.
5. **Challenge:** Stress-test candidates against adverse delays, liquidity drops, and slippage constraints.
6. **Execute:** Present or submit the next strictly authorized financial step.
7. **Recover:** Reconcile unexpected delays or partial fills and reconstruct remaining gaps safely.
8. **Evaluate:** Compare projected vs. observed results, compute decision regret, and update financial priors.

---

## 5. System Architecture

The diagram below depicts the intended logical architecture of AXIOM 4.0, including both the completed frontend interface and backend components planned for Phase 04:

```text
                         User / Treasury Operator
                                    │
                                    ▼
                         AXIOM Application Interface
                     (Next.js 16 Frontend — Implemented)
                                    │
                                    ▼
                   API / Authentication / Workspace Policy
                           (Phase 04 — Planned)
                                    │
                                    ▼
                          Agent Orchestration Service
                                    │
                                    ▼
                          Financial World Model ◀────────────┐
                                    │                        │
                                    ▼                        │
                         Goal and Evidence Investigator     │
                                    │                        │
                ┌───────────────────┼───────────────────┐    │
                ▼                   ▼                   ▼    │
         Symbolic Planner      EVSI Engine       ENS / x402  │
                │                   │            Intelligence│
                └───────────────────┼───────────────────┘    │
                                    ▼                        │
                         Adversarial Digital Twin            │
                                    │                        │
                                    ▼                        │
                   Independent Challenger and Policy Verifier│
                                    │                        │
                                    ▼                        │
                       Authorization and Execution Layer     │
                                    │                        │
                 ┌──────────────────┼──────────────────┐     │
                 ▼                  ▼                  ▼     │
             SaucerSwap          Uniswap         Transfer    │
               Hedera            Unichain        Adapter     │
                 └──────────────────┼──────────────────┘     │
                                    ▼                        │
                         Destination Reconciliation          │
                                    │                        │
                      ┌─────────────┴─────────────┐          │
                      ▼                           ▼          │
              HCS Audit Records          Outcomes / Recovery ┘
                                                 │
                                                 ▼
                                      Persistent Financial Memory
```

### Architecture Responsibilities

- **Application Layer *(Implemented)*:** Wallet connection & inspection, onboarding, treasury management, objective creation, intelligence workspace, Strategy Lab, adversarial Digital Twin UI, execution tracking, Trust Center, activity/audit explorer, and permissions/settings.
- **Backend Layer *(Planned — Phase 04)*:** Authentication, workspace persistence, validated APIs, server-side orchestration, event streaming, and job monitoring.
- **Financial World Model:** Timestamped balances, non-overlapping capital reservations, quotes, allowances, obligations, evidence state, and policy limits.
- **Reasoning Layer:** An LLM interprets natural-language objectives and investigates evidence gaps; a symbolic planner composes typed operations while deterministic valuation compares economic cost. Models never hold unrestricted signing keys.
- **Verification Layer:** Independent challenger rules and deterministic `BigInt` arithmetic check caps, minimum outputs, deadlines, and evidence validity prior to execution.
- **Execution & Learning Layers *(Planned — Phase 04)*:** Protocol adapters interact with supported DEX/transfer venues; destination settlement reconciliation feeds persistent metrics and optional HCS audit anchoring.

---

## 6. Intelligence Modules

AXIOM 4.0 organizes its decision architecture around nine specialized intelligence modules:

1. **Dynamic Liquidity Horizon:** Forecasts deficits across obligations and deadlines while respecting non-overlapping reserves.
2. **Capability Qualification Engine:** Pre-filters operations by network compatibility, authorization, balance sufficiency, and deadline reachability.
3. **Adversarial Financial Digital Twin:** Perturbs transfer delay, liquidity depth, slippage, execution cost, and evidence state to find breaking failure conditions.
4. **Objective-Level Recovery Engine:** Reconciles committed and in-flight capital after partial fills or delays to reconstruct the remaining deficit safely.
5. **Contextual Evidence Intelligence:** Tracks ENS identity, provenance, timestamps, expiry, and downstream strategy invalidation on provider revocation.
6. **Financial Debate and Proof Engine:** Pairs strategy proposals against deterministic policy/safety counterexamples prior to authorization.
7. **Intelligence Portfolio Optimizer:** Evaluates free vs. paid telemetry sources and recalculates marginal EVSI dynamically.
8. **Decision Regret Engine:** Compares observed outcomes against feasible alternatives using decision-time evidence rather than hindsight.
9. **Adaptive Financial World Model:** Updates statistical cost/latency/slippage estimates from reconciled outcomes (statistical parameter updating, not automated LLM retraining).

---

## 7. Financial Intelligence

### Strategy Synthesis

Strategies combine typed operations (swaps, supported withdrawals, transfers, intelligence probes, wait windows, and safe abstention). Economic evaluation accounts for execution fees, price impact, paid telemetry fees, and modeled deadline risk without double-counting committed reserves.

### Expected Value of Sample Information (EVSI)

$$\text{EVSI} = \text{Expected Loss Without Evidence} - \text{Expected Loss With Evidence}$$

$$\text{Net Information Value} = \text{EVSI} - \text{Purchase Cost} - \text{Delay Cost}$$

Paid telemetry is acquired only when modeled Net Information Value is positive, the ENS provider is authorized, and both time and intelligence budgets allow. For example, if expected baseline decision cost is `$100.00` and a `$5.00` probe lowers expected decision cost to `$52.40` (total `$57.40`), modeled net benefit is `$42.60` prior to any delay cost.

### Decisions Under Uncertainty

Direct on-chain and Mirror/RPC reads are used wherever available (`status: "unavailable"` or `"error"` is never coerced to zero). When empirical outcome distributions are absent, the planner and Digital Twin rely on bounded stress presets and explicit uncertainty status (`Unknown`) rather than fabricated risk scores.

---

## 8. Technology and Ecosystem

### Application Tech Stack

| Layer | Technologies Used in This Repository |
| :--- | :--- |
| **Framework & Language** | Next.js `16.5.0` (App Router, Cache Components, Turbopack), React `19.3.1`, TypeScript `5` |
| **Styling & Motion** | Tailwind CSS `v4` (`@tailwindcss/turbopack`), CSS Design Tokens, `motion` (`reducedMotion="user"`), `lenis`, Radix UI (`Dialog`, `Tabs`, `Accordion`, `Tooltip`), `lucide-react` |
| **Visualization** | TradingView `lightweight-charts` `v5`, custom interactive SVG architecture schematics |
| **Web3 & Verification** | `@hashgraph/hedera-wallet-connect`, `@hiero-ledger/sdk`, `viem`, `@walletconnect/ethereum-provider`, `@walletconnect/modal` |
| **Testing & CI/CD** | Node `24` native test runner (`node --test`), ESM TypeScript hooks, ESLint `v10`, Next `typecheck` + production HTTP `200` smoke suite, GitHub Actions + Vercel |

### Protocol & Ecosystem Roles

- **Hedera:** Primary financial settlement layer, independent balance and transaction verification via Hedera Mirror Node, and verifiable decision record anchoring via Hedera Consensus Service (HCS).
- **SaucerSwap:** Candidate local Hedera swap venue for approved asset conversions.
- **Uniswap & Unichain:** External capital discovery, quotes, and source swaps on Unichain Sepolia (`1301`) / Mainnet (`130`).
- **USDT0 *(Candidate Integration)*:** Candidate transfer route for cross-chain settlement replenishment; Uniswap itself serves only as a swap layer, never as a cross-chain bridge.
- **ENS / ENSv2:** Provider naming, resolution previews, and authorization scoping (`Unverified` or draft names never auto-authorize).
- **x402:** Budget-bounded paid intelligence procurement *(UI controls implemented; live x402 payment settlement pending Phase 04)*.
- **Agent Identity:** Target architecture supports verifiable agent identity standards (e.g., ERC-8004 / HCS-14) once backend execution is integrated.

*All live network reads currently perform strictly read-only balance, RPC, and Mirror queries. Live execution adapters and commercial partnerships are not claimed.*

---

## 9. Application Overview & Routes

| Area | Route(s) | Purpose |
| :--- | :--- | :--- |
| **Landing & Docs** | `/`, `/docs` | 12-section product walkthrough, interactive simulations, EVSI & technical reference |
| **Onboarding** | `/app/onboarding` | Multi-step Hedera/Unichain wallet setup, workspace creation, policy limits, demo mode |
| **Overview** | `/app/overview` | Valuation KPIs, settlement vs. external separation, obligation countdowns, chart ranges |
| **Intelligence** | `/app/intelligence`, `/app/intelligence/objectives`, `/app/intelligence/objectives/new` | Workspace command view, natural-language objective extractor, policy-bounded form |
| **Strategy & Twin** | `/app/intelligence/strategies`, `/app/intelligence/digital-twin`, `/app/intelligence/evidence` | Strategy Lab comparison, adversarial stress simulator, EVSI evidence explorer |
| **Treasury** | `/app/treasury`, `/app/treasury/assets`, `/app/treasury/wallets`, `/app/treasury/obligations` | Multichain assets, wallet bindings, scheduled payment obligations, FIFO allocation |
| **Activity & Audit** | `/app/activity`, `/app/activity/transactions`, `/app/activity/execution`, `/app/activity/audit` | Chronological log, Hedera Mirror transactions, capital flow execution, HCS audit export |
| **Trust Center** | `/app/trust` | ENS provider onboarding/revocation, evidence validity tracking, intel budget view |
| **Settings** | `/app/settings` | Financial policy caps, execution toggles, approved networks, workspace & UI preferences |

---

## 10. Project Root Structure

Actual tracked directory and file layout of `AXIOM-4.0`:

```text
AXIOM-4.0/
│
├── .github/
│   └── workflows/
│       └── ci-cd.yml                      GitHub Actions CI & Vercel preview/production CD
│
├── public/
│   └── logos/                             Wallet & DEX marks (HashPack, Kabila, SaucerSwap)
│
├── src/
│   ├── app/                               Next.js App Router pages & layouts
│   │   ├── app/
│   │   │   ├── (shell)/                   Authenticated workspace shell routes (/app/*)
│   │   │   │   ├── activity/              All activity, transactions, execution & HCS audit
│   │   │   │   ├── intelligence/          Workspace, objectives, strategies, twin & evidence
│   │   │   │   ├── overview/              Treasury overview dashboard
│   │   │   │   ├── settings/              Financial permissions & workspace settings
│   │   │   │   ├── treasury/              Assets, wallets, obligations & allocation
│   │   │   │   └── trust/                 ENS Trust Center
│   │   │   └── onboarding/                Multi-step onboarding wizard (/app/onboarding)
│   │   ├── docs/                          Technical documentation view (/docs)
│   │   ├── error.tsx                      Root error boundary
│   │   ├── globals.css                    Tailwind v4 theme & CSS tokens (--axiom-*)
│   │   ├── layout.tsx                     Root document, fonts & providers
│   │   └── page.tsx                       Public landing experience (/)
│   │
│   ├── components/                        Modular UI views & shared primitives
│   │   ├── activity/                      ActivityAuditView & ExecutionWorkspaceView
│   │   ├── app-shell/                     Header, sidebar, workspace switcher, scaffolds
│   │   ├── charts/                        Portfolio & LiquidityTrajectory Lightweight Charts
│   │   ├── chrome/                        Landing navbar, footer, video backdrop & canvas
│   │   ├── icons/                         Custom chain & token SVG marks
│   │   ├── intelligence/                  Workspace, ObjectiveCreationForm, StrategyLab, Twin
│   │   ├── onboarding/                    Onboarding steps, wallet dialogs & policy forms
│   │   ├── overview/                      TreasuryOverviewDashboard
│   │   ├── providers/                     MotionProvider, LenisProvider & WalletProvider
│   │   ├── sections/                      12 landing page sections & simulators
│   │   ├── settings/                      SettingsView
│   │   ├── treasury/                      TreasuryManagementView
│   │   ├── trust/                         TrustCenterView
│   │   └── ui/                            StatePanels (loading/empty/error) & primitives
│   │
│   ├── lib/                               Financial math, state stores, navigation & adapters
│   │   ├── wallets/                       evm-wallet.ts, hedera-mirror.ts, hedera-wallet.ts, unichain-rpc.ts
│   │   ├── activity-audit.ts              Unified timeline builder & CSV/JSON serializer
│   │   ├── app-navigation.ts              Sidebar metadata & contextual section tabs
│   │   ├── axiom-data.ts                  Landing architecture & module reference datasets
│   │   ├── axiom-simulation.ts            Landing scenario simulator calculations
│   │   ├── digital-twin.ts                Stress preset evaluation & BigInt shortfall math
│   │   ├── execution-model.ts             Cross-chain flow model & settlement honesty checks
│   │   ├── flower-tracks.ts               Landing hero flow canvas track geometry
│   │   ├── intelligence-workspace.ts      Objective selection, lifecycle & EVSI state
│   │   ├── networks.ts                    Hedera & Unichain chain IDs, USDC tokens & validators
│   │   ├── objectives.ts                  NL prompt extraction, validation & storage
│   │   ├── settings-model.ts              Policy bounds validation, diff generation & reset guards
│   │   ├── strategy-lab.ts                Candidate construction, scoring & policy checks
│   │   ├── treasury-management.ts         Non-overlapping FIFO allocation & obligation store
│   │   ├── treasury-overview.ts           Base-unit parsers & overview model builder
│   │   ├── trust-center.ts                ENS resolution preview & revocation propagation
│   │   └── workspace-storage.ts           Workspace persistence with secret-field stripping
│   │
│   └── types/
│       └── onboarding.ts                  Shared TypeScript contracts for wallets & workspaces
│
├── tests/                                 Deterministic Node test suite & HTTP route checks
│   ├── helpers/                           register-alias.mjs & test-env.mjs (storage mocks)
│   ├── phase-0302.test.mjs .. 0313.test.mjs Module regression tests across Phases 03.02–03.13
│   ├── unit-core.test.mjs                 Network constants, storage secret stripping & RPC mocks
│   └── smoke-routes.mjs                   Production next start HTTP 200 verification (21 routes)
│
├── .env.example                           Public RPC & WalletConnect configuration template
├── AGENTS.md                              Repository rules for Next.js development
├── LICENSE                                Repository license
├── eslint.config.mjs                      ESLint v10 configuration (Next + TypeScript rules)
├── next.config.ts                         Next.js 16 config (Cache Components, Turbopack)
├── package.json                           Dependencies & npm scripts
└── tsconfig.json                          Strict TypeScript compiler configuration
```

*Planned backend directories such as server orchestration, database migrations, and execution workers will be introduced in Phase 04.*

---

## 11. Getting Started

### Prerequisites

- **Node.js:** `v24.x` (required for native TypeScript ESM stripping in `npm test`)
- **Package Manager:** `npm` (aligned with `package-lock.json`)
- **Optional Wallets:** HashPack / Kabila (Hedera WalletConnect or extension) and MetaMask / EVM wallet configured for Unichain (`1301` Sepolia / `130` Mainnet)

### Installation

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open `http://localhost:3000`.

### Environment Configuration

Configured via [.env.example](.env.example) (all variables have safe client fallbacks during offline development or CI builds):

| Variable | Required | Purpose |
| :--- | :---: | :--- |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | Optional | Reown / WalletConnect v2 Project ID for HashPack & WalletConnect EVM pairing |
| `NEXT_PUBLIC_HEDERA_TESTNET_MIRROR` | Optional | Hedera Testnet Mirror Node base URL (`https://testnet.mirrornode.hedera.com`) |
| `NEXT_PUBLIC_HEDERA_MAINNET_MIRROR` | Optional | Hedera Mainnet Mirror Node base URL (`https://mainnet.mirrornode.hedera.com`) |
| `NEXT_PUBLIC_UNICHAIN_SEPOLIA_RPC` | Optional | Unichain Sepolia JSON-RPC endpoint (`https://sepolia.unichain.org`) |
| `NEXT_PUBLIC_UNICHAIN_MAINNET_RPC` | Optional | Unichain Mainnet JSON-RPC endpoint (`https://mainnet.unichain.org`) |
| `NEXT_PUBLIC_ETHEREUM_RPC` | Optional | Ethereum mainnet RPC fallback used by ENS preview resolution in `trust-center.ts` |

Never commit `.env.local` or server-side private keys. Future backend signing, solver credentials, database URLs, and HCS operator keys belong strictly server-side.

### Verification Commands

```bash
npm run lint         # ESLint checks across src/ and tests/
npm run typecheck    # next typegen && tsc --noEmit
npm test             # Deterministic offline unit & phase regression suite (tests/*.test.mjs)
npm run build        # Production Next.js Turbopack build
npm run test:smoke   # Boots next start and verifies HTTP 200 across all 21 routes
```

---

## 12. CI/CD Pipeline

Automated workflows live in [.github/workflows/ci-cd.yml](.github/workflows/ci-cd.yml) and run on pushes to `main`, pull requests targeting `main`, and manual `workflow_dispatch`:

1. **`quality`:** Installs via `npm ci` and runs `npm run lint`, `npm run typecheck`, and `npm test` on `ubuntu-latest` (`Node 24`).
2. **`build_and_smoke`:** Runs after `quality`, restores `.next/cache`, builds the production bundle (`npm run build`), and verifies HTTP `200` responses across all 21 routes (`npm run test:smoke`).
3. **`deploy_preview` / `deploy_production`:** Validates Vercel secrets, pulls the Vercel target configuration (`preview` for PRs, `production` for `main`), creates a `--prebuilt` deployment artifact, publishes the deployment URL to the GitHub Environment (`preview` / `production`), and checks production health endpoints (`/` and `/app/overview`).

To enable automated Vercel deploys, add these GitHub Actions repository secrets:
- `VERCEL_TOKEN`
- `VERCEL_ORG_ID`
- `VERCEL_PROJECT_ID`

---

## 13. Security and Verification

1. **Read-only wallet connectivity:** Connecting HashPack, Kabila, or an EVM wallet exposes public addresses and balances only; it never transfers autonomous signing authority.
2. **Policy isolation & client hygiene:** Workspace storage strips any sensitive key-like fields (`privateKey`, `seedPhrase`, `mnemonic`), and changing Hedera network/account automatically resets cross-chain permissions and account bindings.
3. **Strict chain separation:** Unichain USD/ETH holdings are tracked separately and never inflate Hedera settlement liquidity.
4. **Honest failure states:** Failed RPC or Mirror queries report `Unavailable` / `Error` with retry paths rather than coerced zeros.
5. **Untrusted evidence until verified:** ENS resolution checks run without silent provider authorization; revoking a provider flags dependent decisions and disables future auto-selection without rewriting historical ledger state.
6. **Destination finality only:** Initiated transfers or swaps track as in-flight; only verified destination balance credit closes a settlement gap.
7. **Isolated environments:** `demo`, `testnet`, and `mainnet` records never merge.
8. **HCS integrity boundary:** Local record hashing prepares payloads cleanly for HCS anchoring, which establishes ordering and tamper-evidence—not proof of external market truth.

AXIOM is designed to abstain whenever constraints cannot be proven feasible. This repository is under active development and makes no claim of completed external smart-contract security audits or production fund custody readiness.

---

## 14. Validation and Development Status

### Evaluation Approach

AXIOM 4.0 benchmarks will compare matched objectives, budgets, permissions, and starting balances across baseline automation vs. active EVSI investigation vs. challenger verification—measuring deadline completion, execution cost, telemetry spend, decision regret, recovery rate, and policy compliance. Simulated disruptions remain clearly labeled as simulations.

### Current Scope Matrix

| Status | Area |
| :--- | :--- |
| **Complete (Frontend + Offline CI/CD)** | Onboarding flow, Overview dashboard, Intelligence Workspace, Objective Creation, Strategy Lab UI, Adversarial Digital Twin UI, Treasury Management, Execution UI, ENS Trust Center UI, Activity & Audit UI, Financial Settings, shared loading/empty/error states, ESLint/TypeScript/unit/smoke GitHub Actions CI & Vercel CD workflow |
| **In Progress / Planned (Phase 04+)** | Backend API & persistence, Hedera/SaucerSwap live adapters, Uniswap cross-chain routing & USDT0 settlement reconciliation, live x402 payment settlement, HCS topic publishing, autonomous execution orchestration, and empirical comparative benchmarks |

---

## Project Vision & License

AXIOM moves institutional DeFi automation beyond brittle scripts toward bounded financial judgment: systems that anticipate settlement risk, price the value of evidence, stress-test assumptions, recover gracefully, and learn from reconciled outcomes.

**Intelligence before execution.**

See [LICENSE](LICENSE) for repository licensing.
