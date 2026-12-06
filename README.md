# AXIOM

**Predictive and Adaptive Cross-Chain Financial Intelligence Agent**  
*Anticipate. Challenge. Recover. Improve.*

AXIOM is an autonomous DeFi treasury agent system designed to help treasury operators obtain the right liquidity, on the right network, before a financial deadline. It combines financial planning, uncertainty analysis, evidence acquisition, independent verification, and adaptive execution within explicit policy boundaries.

Hedera serves as the primary settlement network, Uniswap on Unichain provides access to external liquidity, ENS supports provider identity and authorization, and x402 enables economically justified information purchases.

- **Project Focus:** ETHGlobal Agentic Markets — Smartest DeFi Agent
- **Development Status:** **AXIOM 4.0 Phases 03–09 are implemented and locally verified.** Frontend surfaces, PostgreSQL/RLS persistence (`0001`–`0013`), Hedera/SaucerSwap V1/HCS live testnet integration, Financial World Model, Core Intelligence Engine, Execution/Recovery DAG, and Phase 09 security/benchmark suites are implemented. Live Unichain, x402 Facilitator, and LLM (`Config B`) paths remain fail-closed when external credentials are unset; mainnet execution is disabled.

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
- **Backend Layer *(Partially Implemented — Phase 04)*:** Validated server configuration, `/api/health` integration checks, Supabase PostgreSQL persistence with row-level security, Supabase Auth sessions, Hedera wallet ownership verification, and workspace authorization are implemented. Treasury/objective/policy APIs (04.04) and durable agent orchestration with private Realtime event streaming (04.05), and classified financial memory with Supabase Cron background monitoring (04.06) are implemented.
- **Identity Layer *(Implemented — Phase 04.03)*:** Supabase Auth (Sign-In with Ethereum or an email link) with SSR cookie sessions refreshed by `src/proxy.ts`. Native Hedera accounts prove ownership by signing a single-use server challenge, verified against the account key on the Mirror Node. Wallet connection, sign-in, ownership proof, and execution authorization stay separate; none of them grants spending authority.
- **Persistence Layer *(Implemented — Phase 04.02)*:** Supabase-managed PostgreSQL accessed only from the server through `pg`. Forward-only SQL migrations, exact base-unit amounts, append-only financial history, a per-workspace audit hash chain, and non-overlapping capital reservations enforced by the database.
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
| **Database** | Supabase PostgreSQL `17`, `pg` (verified TLS with the Supabase root CA), plain SQL migrations, row-level security |
| **Testing & CI/CD** | Node `24` native test runner (`node --test`), ESM TypeScript hooks, PGlite in-process PostgreSQL, real-Postgres concurrency suite, ESLint `v10`, Next `typecheck` + production HTTP `200` smoke suite, GitHub Actions + Vercel |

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
│       └── ci.yml                         GitHub Actions CI verification (Vercel handles CD)
│
├── db/
│   ├── migrations/                        Forward-only SQL: core schema, runtime role & RLS, search_path pinning
│   └── migrate.mjs                        Locked, transactional migration runner (npm run db:migrate)
│
├── public/
│   └── logos/                             Wallet & DEX marks (HashPack, Kabila, SaucerSwap)
│
├── src/
│   ├── app/                               Next.js App Router pages & layouts
│   │   ├── api/                           health, auth/session, workspaces, wallets/challenge & wallets/verify routes
│   │   ├── auth/callback/                 Email sign-in link target (PKCE code exchange)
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
│   │   ├── execution/                     SwapPanel, Web3InfraPanels & WorldModelPanel (Phase 06 telemetry)
│   │   ├── icons/                         Custom chain & token SVG marks
│   │   ├── intelligence/                  Workspace, AgentRunPanel, ObjectiveCreationForm, StrategyLab, Twin
│   │   ├── monitoring/                    MonitoringStatus & MonitoringControls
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
│   │   ├── server/                        Server-only auth, pg store, agent, memory, Web3 (05.01–05.08) & Financial World Model (world-*.ts)
│   │   ├── supabase.ts                    Browser Supabase client, cookie options & same-origin API helper
│   │   ├── wallets/                       evm-wallet.ts, hedera-mirror.ts, hedera-wallet.ts, unichain-rpc.ts
│   │   ├── activity-audit.ts              Unified timeline builder & CSV/JSON serializer
│   │   ├── app-navigation.ts              Sidebar metadata & contextual section tabs
│   │   ├── axiom-data.ts                  Landing architecture & module reference datasets
│   │   ├── axiom-simulation.ts            Landing scenario simulator calculations
│   │   ├── digital-twin.ts                Stress preset evaluation & BigInt shortfall math
│   │   ├── execution-model.ts             Cross-chain flow model & settlement honesty checks
│   │   ├── flower-tracks.ts               Landing hero flow canvas track geometry
│   │   ├── intelligence-workspace.ts      Objective selection, lifecycle & EVSI state
│   │   ├── networks.ts                    Hedera, Unichain, USDT0 OFT, SaucerSwap V2 & ERC-8004 addresses
│   │   ├── objectives.ts                  NL prompt extraction, validation & storage
│   │   ├── settings-model.ts              Policy bounds validation, diff generation & reset guards
│   │   ├── strategy-lab.ts                Candidate construction, scoring & policy checks
│   │   ├── treasury-management.ts         Non-overlapping FIFO allocation & obligation store
│   │   ├── treasury-overview.ts           Base-unit parsers & overview model builder
│   │   ├── trust-center.ts                ENS resolution preview & revocation propagation
│   │   ├── workspace-api.ts               Typed client helpers for treasury, policy & Web3 workspace APIs
│   │   └── workspace-storage.ts           Workspace persistence with secret-field stripping
│   │
│   ├── proxy.ts                           Supabase session refresh before /app, /api and /auth requests
│   └── types/
│       ├── execution.ts                   Phase 08 DAG execution, reconciliation & recovery contracts
│       ├── finance.ts                     Persisted financial & Web3 record contracts (mirror the schema)
│       ├── intelligence.ts                Phase 07 planner, Digital Twin, EVSI, proof, regret & recovery contracts
│       ├── onboarding.ts                  Shared TypeScript contracts for wallets & workspaces
│       └── world-model.ts                 Phase 06 Financial World Model state, risk, temporal, evidence & calibration types
│
├── docs/                                  Phase 09 master audit report & remediation checkpoint
│
├── tests/                                 Deterministic Node test suite & HTTP route checks
│   ├── fixtures/                          Frozen unseen objectives (09.05) & 32-scenario benchmark runner/results (09.06)
│   ├── helpers/                           register-alias.mjs & test-env.mjs (storage mocks)
│   ├── integration/                       Real Supabase Auth, PostgreSQL concurrency & security tests (npm run test:db)
│   ├── phase-0302.test.mjs .. 0313.test.mjs Module regression tests across Phases 03.02–03.13
│   ├── phase-0401.test.mjs .. 0406.test.mjs Server config, PGlite persistence, auth, APIs, agent runs & monitoring tests
│   ├── phase-0501.test.mjs .. 0508.test.mjs Hedera/SaucerSwap, Uniswap/Unichain, USDT0 OFT, ENS, x402, HCS & HCS-14/ERC-8004 tests
│   ├── phase-0601.test.mjs .. 0607.test.mjs Phase 06 Financial World Model & scenario demonstration tests
│   ├── phase-0701.test.mjs .. 0707.test.mjs Phase 07 Core Intelligence Engine & demonstration tests
│   ├── phase-0801.test.mjs .. 0807.test.mjs Phase 08 Execution Coordinator, Reconciliation, Recovery & Lifecycle tests
│   ├── phase-0901.test.mjs .. 0908.test.mjs Phase 09 security, revocation, math, adversarial/unseen, benchmark & live on-chain tests
│   ├── unit-core.test.mjs                 Network constants, storage secret stripping & RPC mocks
│   └── smoke-routes.mjs                   Production next start HTTP 200 verification (21 routes)
│
├── .env.example                           Public & server-only configuration template (no values)
├── AGENTS.md                              Repository rules for Next.js development
├── LICENSE                                Repository license
├── eslint.config.mjs                      ESLint v10 configuration (Next + TypeScript rules)
├── next.config.ts                         Next.js 16 config (Cache Components, Turbopack)
├── package.json                           Dependencies & npm scripts
└── tsconfig.json                          Strict TypeScript compiler configuration
```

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
| `DATABASE_URL` | Backend | Server-only runtime connection as the restricted `axiom_app` role (no `ssl*` URL parameters) |
| `DATABASE_MIGRATION_URL` | Migrations | Server-only schema-owner connection used by `npm run db:migrate` and `npm run test:db` |
| `DATABASE_CA_CERT` | Backend | Supabase root CA PEM (single line with `\n` escapes); TLS certificate and hostname are always verified |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Auth | Public project URL and publishable key used by Supabase Auth (never the secret or service role key) |
| `CRON_SECRET` | Optional | Server-only secret (32+ chars) used to sign `POST /api/agent/process` sweep dispatches via short-lived HMAC-SHA256 (`X-Axiom-Signature`, `X-Axiom-Timestamp`, `X-Axiom-Dispatch-Id`); also stored in Supabase Vault |
| `HEDERA_AGENT_EXECUTION` / `HEDERA_OPERATOR_ID` / `HEDERA_OPERATOR_KEY` | Optional | Dedicated **testnet** agent account (`testnet` enables it; DER private key, server-only) that may sign AXIOM-authorized swaps of at most 5 HBAR; ignored on mainnet |
| `AXIOM_APP_URL` / `AXIOM_SWEEP_SCHEDULE` | Scheduler | Deployment origin Supabase Cron calls, and the Cron schedule (default `* * * * *`); read only by `npm run db:scheduler` |

Server variables (`AXIOM_ENVIRONMENT`, `AUTH_SECRET`, Hedera operator, Uniswap, ENS, x402, Anthropic) are documented inline in [.env.example](.env.example). Never commit `.env.local`, database passwords, the Supabase service role key, or private keys; none of them may use a `NEXT_PUBLIC_` prefix.

### Database Setup (Supabase PostgreSQL)

1. **Configure:** Set `DATABASE_MIGRATION_URL` (the `postgres` role over the direct or session-pooler connection), `DATABASE_CA_CERT` (Dashboard → Database settings → SSL), and `DATABASE_URL` in `.env.local`.
2. **Migrate:** `npm run db:migrate` applies pending files in `db/migrations/` under an advisory lock, each in its own transaction. Reruns are no-ops; migrations are forward-only.
3. **Enable the runtime role (one time, as an admin in the SQL editor):** `alter role axiom_app with login password '<generated secret>';` — then use that role in `DATABASE_URL`.
4. **Connection mode:** Use the direct connection locally (IPv6). On Vercel or other serverless hosts, use the **transaction pooler** (`axiom_app.<project-ref>@<pooler-host>:6543`); every request runs inside a transaction with transaction-local settings, so pooling is safe.
5. **Configure Auth (Dashboard → Authentication):** enable **Email** (with **Confirm email** on) and **Web3 Wallet → Ethereum**; set the Site URL and add `<origin>/auth/callback` for every environment (local, preview, production) to the redirect allow list.
6. **Verify:** `npm run build && npm run test:db` runs the real Auth, Postgres concurrency and security suites, then `GET /api/health` reports `database` and `authentication` as `available`.

**Agent orchestration (04.05):** `POST /api/workspaces/{id}/objectives/{objectiveId}/runs` creates (or returns the active) run for the objective's current revision; `GET …/runs/{runId}`, `…/events?after=<seq>`, and `POST …/cancel | retry | process` manage it. Tasks are leased rows (atomic claim, fencing, lease recovery, bounded retries with backoff) advanced only by bounded invocations: the creating request (`after()`), the open Intelligence Workspace, or the background sweep (see Scheduler below). Runs coordinate the nine modules; unimplemented modules report `unavailable` and the run waits. Runs never sign, reserve or move funds. Committed run events send a cursor-only signal to private Realtime topics `run:<id>` and `workspace:<id>`, which only workspace members can join. Clients then fetch events from the API. In Dashboard → Realtime → Settings, turn off **Allow public access**.

**Financial memory & monitoring (04.06):** `GET /api/workspaces/{id}/memory` is a read-only, classified view over existing records (balances, conditions, observations, evidence, strategies, simulations, executions, policies), filtered by `kind`, `classification` (`verified | unverified | estimate | simulation | execution_outcome | configuration`), `network`, `asset`, `objective`, `from`/`to`, `match` (JSON containment) and `module`, newest first with keyset `cursor` pagination (max 200). A workspace has exactly one environment, so demo, testnet and mainnet never mix. Verified execution outcomes require a confirmed on-chain operation. `GET | PATCH /api/workspaces/{id}/monitoring` lets writers opt a testnet/mainnet workspace into checks every 5, 15, 30 or 60 minutes. Each check reads balances for the policy's approved networks only, with the enabling member's current authority (it stops if they lose write access), and records deduplicated conditions: shortfalls, obligations due, expired objectives, stale observations, unavailable networks, expired evidence, revoked providers, interrupted tasks and emergency pause. Events fire on detection, material change and clearing. Clearing means a threshold is no longer met, never that anything settled.

**Web3 infrastructure modules (05.03–05.08, migration `0009_web3_infrastructure.sql`):**
- **Uniswap & Unichain (05.03):** `GET | POST /api/workspaces/{id}/uniswap` and `POST …/uniswap/prepare` quote swaps on Unichain Mainnet (`130`) and Unichain Sepolia (`1301`) via Uniswap Trading API (when `UNISWAP_API_KEY` is configured) with transparent on-chain fallback to Uniswap V3 `QuoterV2`, `SwapRouter02`, Permit2, and V4 `PoolManager` / `StateView`. Token math is exact `BigInt`, approvals are strictly bounded (never `MaxUint256`), and receipts are verified on-chain via JSON-RPC.
- **Cross-Chain Liquidity (05.04):** `GET | POST /api/workspaces/{id}/cross-chain` and `GET | PATCH …/cross-chain/{transferId}` implement mainnet-verified cross-chain funding (`Unichain USDC -> Uniswap -> USDT0 LayerZero OFT 0xc07be8994d035631c36fb4a89c918cefb2f03ec3 EID 30320 -> Hedera OFT 0.0.10282786 / token 0.0.10282787 EID 30316 -> SaucerSwap V2 0.0.3949434 -> Hedera USDC`), verifying destination token associations (`inspectTokenAccess`) prior to execution and tracking mid-flight `reconciliation_required` recovery states. Because `USDT0` has no official Unichain Sepolia / Hedera Testnet deployment, testnet workspaces honestly report `unsupported`.
- **ENS Identity & Trust (05.05):** `GET | POST /api/workspaces/{id}/providers` and `GET | PATCH | POST …/providers/{providerId}` resolve forward/reverse Ethereum L1 ENS bindings, enforce SSRF validation on TXT endpoints, verify EIP-191 signed evidence envelopes, and deterministically invalidate dependent unexecuted runs/allocations upon provider revocation without mutating historical evidence. `ENSIP-25`, `ENSIP-26` (`agent-context` / `agent-endpoint`), and `ENSIP-31` (`payment-preferences`) are explicitly labeled as **Draft / application-level extensions**.
- **x402 Intelligence Payments (05.06):** `GET | POST /api/workspaces/{id}/x402` and `GET | PATCH …/x402/{paymentId}` implement HTTP `402` `PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE` negotiation and Facilitator `/supported`, `/verify` (read-only), and `/settle` flows with strict SSRF protection, 128 KiB response caps, payload sanitization, cumulative intelligence budget & EVSI bounds, explicit approval gating, duplicate-nonce locks, and fail-closed `uncertain` timeout handling.
- **HCS Decision Audit (05.07):** `GET | POST /api/workspaces/{id}/audit/topics` and `GET | POST …/audit/anchor` create HCS topics (when funded `HEDERA_OPERATOR_ID` / `HEDERA_OPERATOR_KEY` are configured), redact PII/credentials into canonical SHA-256 commitments before submission, block duplicate anchoring (`409`), and verify consensus messages against the Hedera Mirror Node.
- **Agent Identity & Capability Verification (05.08):** `GET | POST | PATCH /api/workspaces/{id}/agent-identity` generates deterministic HCS-14 UAID/DID identifiers and SHA-256 capability manifests, inspects live Ethereum Mainnet/Sepolia **Draft EIP-8004** registries (`IdentityRegistry`, `ReputationRegistry`, `ValidationRegistry`), supports key rotation and revocation, and strictly separates provenance/capability attestation from treasury spending authority (`grantsSpendingAuthority: false`).

**Financial World Model (Phase 06, migration `0010_financial_world_model.sql`):**
`GET | POST /api/workspaces/{id}/world-model` synthesizes the deterministic, evidence-driven mathematical foundation for the upcoming Phase 07 Core Intelligence Engine (`agent.ts` tasks `load_treasury_context`, `dynamic-liquidity-horizon`, `world_executable_liquidity`, `world_evidence_intelligence`, `world_uncertainty_and_calibration`, `adaptive-financial-world-model`):
- **Financial State Representation (06.01, [world-state.ts](src/lib/server/world-state.ts)):** Tracks capital conservation in exact base-unit `BigInt` (`observedTotal`, `availableCapital`, `reservedCapital`, `committedCapital`, `inFlightCapital`, `finalizedCapital`), preserves `null` for missing wallet observations (`never 0`), deducts post-snapshot finalizations without double-spend, strictly excludes in-flight incoming cross-chain transfers from settlement balances (`inFlightIncomingExcluded`), flags stale (`>5m`) or conflicting observations, and hashes deterministic state snapshots into immutable `world_model_snapshots`.
- **Market & Executable Liquidity (06.02, [world-liquidity.ts](src/lib/server/world-liquidity.ts)):** Distinguishes spot references from executable constant-product/quoter quotes across local Hedera SaucerSwap V1, Unichain Uniswap V3/V4, and Mainnet `USDT0` LayerZero OFT -> SaucerSwap V2 routes (never claims spot liquidity is executable or invents testnet `USDT0` routes); closes DB reads before external queries and tracks 8 feasibility flags without double-counting fees or HBAR gas.
- **Uncertainty & Risk Model (06.03, [world-uncertainty.ts](src/lib/server/world-uncertainty.ts)):** Computes empirical quantiles and analytical Wilson score intervals only when verified non-quarantined samples meet `DEFAULT_MIN_EMPIRICAL_SAMPLES = 10` under strict environment/protocol/size isolation; falls back honestly to `conservative_scenario_fallback` across 7 deterministic stress scenarios and minimax worst-case regret without fabricating probabilities, while mapping correlated shared-network/bridge/pool/provider dependencies.
- **Contextual Evidence Intelligence (06.04, [world-evidence.ts](src/lib/server/world-evidence.ts)):** Separates EIP-191 cryptographic signature authenticity from factual usability via 10 deterministic validation checks, neutralizes untrusted payload injections, invalidates `evidence_dependencies` and unexecuted strategies on revocation/expiration/conflict while preserving acquisition history, detects correlated source overlap clusters for future EVSI optimization, and refuses to fabricate provider reliability percentages below sample thresholds (`pointEstimate: null`).
- **Temporal Model & Dynamic Liquidity Horizon (06.05, [world-temporal.ts](src/lib/server/world-temporal.ts)):** Partitions liquidity into 6 epistemic buckets, constructs multi-checkpoint timelines across obligations/expirations without crediting `estimatedIncoming` as confirmed liquidity, runs DAG topological critical-path analysis (no double counting of parallel preparation vs. sequential legs), flags inputs expiring before execution, and detects economically attractive routes that violate deadlines conservatively.
- **Adaptive Financial World Model (06.06, [world-adaptive.ts](src/lib/server/world-adaptive.ts)):** Quarantines unverified, user-entered, simulation, unreconciled, env-mismatched, timestamp-inverted, and MAD outlier observations (`detectMadOutliers`, `z > 3.5`) into `observation_quarantine` without mutating raw logs; runs recency-weighted calibration with zero-leakage chronological 75%/25% held-out validation above `MIN_HELDOUT_TOTAL_SAMPLES = 12` (`MIN_CALIBRATION_SAMPLES = 8`), blocks degraded candidates (`rejected_degraded` when `candidateMaeOrBrier > baseline * 1.05`), and preserves exact historical version lineage (`getDecisionCalibrationLineage`).
- **Unified Model & Scenario Demo ([world-model.ts](src/lib/server/world-model.ts)):** Assembles coherent snapshots with dependency edges, freshness-guarded short-lived caching, and a reproducible scenario demonstration (`tests/phase-0607.test.mjs`) layering a hypothetical urgent 120s deadline over live read-only protocol telemetry. Limitations: Phase 07 Core Intelligence Engines (`contextual-evidence-intelligence` optimizer, `capability-qualification-engine`, `adversarial-financial-digital-twin`, `financial-debate-and-proof-engine`, `decision-regret-engine`) remain intentionally gated as upcoming Phase 07 work.

**Scheduler:** `npm run db:scheduler -- enable` stores `CRON_SECRET` and `AXIOM_APP_URL` in Supabase Vault and schedules `axiom-sweep`. Since migration `0013_security_hardening.sql`, `axiom_private.dispatch_sweep()` signs each dispatch with a short-lived (`+-120s`) RFC 2104 HMAC-SHA256 signature (`X-Axiom-Dispatch-Id`, `X-Axiom-Timestamp`, `X-Axiom-Path`, `X-Axiom-Signature`) over `pg_net` instead of placing a plaintext Bearer secret in `net.http_post` headers, and `/api/agent/process` enforces atomic replay protection (`scheduler_dispatch_replay`) while rejecting static `Bearer` tokens (`401`). `npm run db:scheduler -- status` shows recent runs; `-- disable` unschedules the jobs and keeps the history. A sweep holds a 60 s lease (overlapping calls are skipped), advances due agent tasks, then checks up to 3 due workspaces within 15 s. `/api/health` reports the scheduler as `operational` only after a Cron-dispatched sweep has succeeded in the last 5 minutes; manual calls never count. Keep `net` out of Dashboard → API → Exposed schemas.

Security model: every protected API verifies the Supabase session server-side (`getClaims`; writes also `getUser`, so signed-out or revoked sessions cannot change state), derives the user from it, and checks workspace membership in the same transaction. `axiom_app` cannot bypass RLS, create objects, delete rows, or change workspace ownership or roles. Every table has row-level security keyed to the workspace membership of the current user, and Supabase Data API access (`anon` / `authenticated`) is revoked, so the publishable key cannot read or write financial data.

**Hedera SDK, Agent Kit & SaucerSwap (05.01–05.02):** `@hiero-ledger/sdk` 2.91 (one deduplicated copy shared with `@hashgraph/hedera-wallet-connect` through a scoped npm override) and `@hashgraph/hedera-agent-kit` 4.2. Server modules: [hedera.ts](src/lib/server/hedera.ts) (strict network mapping, Mirror Node reads with exact integers, lazily created operator-less query client, the optional testnet agent signer, and Agent Kit with only its official read-only query plugins in `RETURN_BYTES` mode, so the kit itself never signs), [saucerswap.ts](src/lib/server/saucerswap.ts) (SaucerSwap V1 on its [official deployments](https://docs.saucerswap.finance/developerx/contract-deployments): factory `getPair` / pair `getReserves` liquidity, router `getAmountsOut` / `getAmountsIn` quotes, BigInt slippage bounds, price impact, a Mirror Node gas estimate and `eth_call` simulation, 60 s validity), and [execution.ts](src/lib/server/execution.ts) (policy checks, authorization, submission, settlement verification). A REST price is never treated as an executable quote. Scope: HBAR into the workspace settlement asset (testnet USDC `0.0.429274`) through router `0.0.19264` and WHBAR `0.0.15058`; V2 pools, other assets, Uniswap, bridging and HCS are out of scope.

| Endpoint | Role | Purpose |
| :--- | :--- | :--- |
| `GET /api/workspaces/{id}/hedera` | member | Capability registry (`configured \| available \| unavailable \| unauthorized \| unsupported \| unverified`) and live pool reserves |
| `POST /api/workspaces/{id}/swaps` | owner, operator | Executable quote for an objective, persisted as an unexecuted `hedera_local` strategy with every policy check |
| `POST /api/workspaces/{id}/swaps/{strategyId}/authorize` | owner, approver | Authorizes the exact intent (`mode: agent \| wallet`) |
| `GET \| POST /api/workspaces/{id}/executions/{executionId}` | member / owner, operator | Lifecycle and verified outcome / submit once (wallet mode posts the signed bytes) |

Deterministic checks run when quoting, again when authorizing, and again before submission. They cover network and environment (mainnet execution is disabled), allowed operations and networks, the emergency pause, the objective's funding sources, assets, router and route, wallet role and verified ownership, the recipient (the objective destination, associated or auto-associating), slippage, price impact and worst-case loss against spot, quote validity and a successful simulation, unreserved HBAR covering the input plus the maximum fee, per-operation, 24-hour, capital and network-fee limits, the objective deadline and revision, and, in agent mode, that the agent signs only for its own account and at most 5 HBAR. An LLM cannot change any outcome. Authorization stores the intent's SHA-256 in the append-only authorization and the intent in the hash-chained audit log; the execution, the operation with its pre-generated transaction ID, and a committed capital reservation are written in the same transaction. Each quote can be authorized once, and authorizations expire within 110 s. Execution claims `pending → executing` conditionally, requotes against the hash-bound intent, then signs or (wallet mode) verifies that the signed bytes equal the intent and carry a valid ED25519/ECDSA signature for the sender's Mirror Node key. It persists `submitted` before contacting the network and never resubmits; unknown outcomes become `reconciliation_required`. Settlement is decided only by the Mirror Node transaction record and contract result (sender, router, HBAR spent, output received ≥ minimum, fee ≤ maximum, consensus timestamp). Only then is the operation confirmed and the capital finalized at the actual amount, with verified `settlement_outcome`, `execution_cost` and `delivery_time` observations. Precheck rejections, reverts (fee recorded) and transactions never seen after their validity window release capital. A below-minimum result stays held for reconciliation. Wallet-mode bytes are frozen for a single node because WalletConnect signers sign one node's body. Allowances are not needed (HBAR is the payable amount), and association or allowance changes are not exposed. The Execution Workspace shows quote, authorization, status, verified received amount and HashScan link; Treasury, Strategy Lab, Intelligence and Trust Center show a one-line capability status, and Activity labels swap events.

**Genuine testnet execution evidence (verified 2026-12-05):** one explicitly authorized SaucerSwap V1 swap, submitted through the AXIOM API by the opt-in integration test (`AXIOM_LIVE_SWAP=1 npm run test:db`; routine runs skip it) and signed by the dedicated testnet agent account `0.0.11746090` (EVM alias `0xecb74f0d25908d33675d0547533b216ed22621a1`).

| Evidence | Value |
| :--- | :--- |
| Transaction ID | `0.0.11746090@1796478490.550733161` |
| Explorer | [HashScan](https://hashscan.io/testnet/transaction/0.0.11746090-1796478490-550733161) · EVM hash `0xd2dbb34a3880cf7c1565adcec997bf8bed1762a46b5567d7331c551ee3fdc0e6` |
| Consensus | `1796478502.523153104`, result `SUCCESS`, router contract `0.0.19264`, gas used 143,855 of 193,357 |
| Quote | 1 HBAR exact input via router `getAmountsOut`; expected 2,946, minimum 2,931 USDC base units (50 bps slippage), price impact 10 bps, maximum network fee 75,022,516 tinybars |
| Authorization | Approver-authorized intent `sha256:671def6a9bb0764cf3471a4d40535908032ae1bbcde7ce920f747beda7e1d9cc`, `local-swap` only, 110 s expiry |
| HBAR spent | 127,907,870 tinybars = 100,000,000 swap input (to WHBAR `0.0.15057`, minted 1 WHBAR to the pool) + 27,907,870 network fee (`0.0.802`) |
| Received | 2,946 base units (0.002946 USDC, `0.0.429274`) from the pool to `0.0.11746090`, ≥ the 2,931 minimum; USDC balance 0 → 2,946 |
| AXIOM records | Execution `settled`; operation `confirmed` with fee; HBAR allocation `finalized` at 127,907,870; verified `settlement_outcome`, `execution_cost` and `delivery_time` (2 s) observations from the Mirror Node; hash-chained `financial_authorization` → `execution_result: settled` audit records |

Before the swap, the agent account needed two one-time setup transactions, each explicitly approved and submitted outside the swap flow because AXIOM does not expose association or account operations:

- **Key activation.** Accounts funded at an EVM address are *hollow* (no key on the Mirror Node), and AXIOM's ownership proof requires a key. A 0-HBAR self-transfer, `0.0.11746090@1796477163.060311898` (fee 228,140 tinybars), activated the key.
- **USDC association.** `0.0.11746090@1796477583.916069927` (fee 114,070,175 tinybars).

Two findings came out of this:

- **Alias recipients.** An account with an EVM alias cannot receive the router's token transfer at its long-zero address, so quotes encode the recipient's Mirror Node EVM address.
- **Simulation and auto-association.** The Mirror Node simulation does not model automatic token association, so unassociated recipients fail the pre-authorization simulation and are refused.

Wallet-mode signing has not been tested with a real wallet.

**Phase 09 native autonomous Hedera Testnet & HCS verification (`LIVE 09.08`, no `submitHook`):** executed via `AXIOM_RUN_LIVE_0908=1 node --import ./tests/helpers/register-alias.mjs --test tests/phase-0908.test.mjs` (`6/6` passed) using the native autonomous `engine.stepPlan` path with Phase D atomic finalization (`auditRecordId` emitted) and Mirror Node verification against operator `0.0.11746090` (total spend `45,956,921` tinybars = `0.45956921 HBAR <= 1.00 HBAR`):

| Evidence | Value |
| :--- | :--- |
| Native Swap Tx ID | `0.0.11746090@1796543898.086434269` ([HashScan](https://hashscan.io/testnet/transaction/0.0.11746090-1796543898-086434269)) |
| Swap Consensus & Amounts | `SUCCESS` at `1796543905.186955104`; `0.20 HBAR` (`20,000,000` tinybars) → `9,823` USDC (`0.009823 USDC`); fee `25,174,625` tinybars; plan `completed` & `objectiveCompleted: true` |
| HCS Topic & Anchor | Topic `0.0.11756615` (seq `2`), Anchor Tx `0.0.11746090@1796543908.569917095` ([HashScan](https://hashscan.io/testnet/transaction/0.0.11746090-1796543908-569917095)), `consensusTimestamp: 1796543916.050230104`, `mirrorVerified: true` |
| Prior Discovery Run (Agent 06) | Swap `0.0.11746090@1796531242.531230891` (`0.20 HBAR` → `9,831` USDC, [HashScan](https://hashscan.io/testnet/transaction/0.0.11746090-1796531242-531230891)), Topic Create `0.0.11746090@1796531325.405135634` ([HashScan](https://hashscan.io/testnet/transaction/0.0.11746090-1796531325-405135634)), Anchor seq `1` `0.0.11746090@1796531334.450961952` ([HashScan](https://hashscan.io/testnet/transaction/0.0.11746090-1796531334-450961952)) |

### Verification Commands

```bash
npm run lint         # ESLint checks across src/ and tests/
npm run typecheck    # next typegen && tsc --noEmit
npm test             # Deterministic offline unit & phase regression suite, incl. PGlite schema tests (tests/*.test.mjs)
npm run db:migrate   # Apply pending SQL migrations (requires DATABASE_MIGRATION_URL)
npm run test:db      # Real Supabase Auth + PostgreSQL suites (needs npm run build; skipped without Supabase variables)
npm run build        # Production Next.js Turbopack build
npm run test:smoke   # Boots next start and verifies HTTP 200 across all 21 routes
```

---

## 12. CI/CD Pipeline

- **Continuous Integration ([ci.yml](.github/workflows/ci.yml)):** Runs a single streamlined `verify` job on pushes to `main`, pull requests targeting `main`, and manual `workflow_dispatch`—installing pinned dependencies (`npm ci`), running `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run test:smoke` across all 21 application routes.
- **Continuous Deployment (Vercel GitHub Integration):** Handled natively by Vercel on pull requests (Preview deployments) and merges to `main` (Production deployments) with zero duplicate CI deploy pipelines.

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
9. **Database-enforced financial integrity:** Amounts are exact integer base units; financial history is append-only; audit records form a per-workspace SHA-256 hash chain; capital reservations are serialized per wallet and rejected when the latest balance observation is older than 5 minutes.
10. **Least-privilege persistence:** The runtime role is restricted by row-level security on every table, connections verify TLS against the Supabase root CA, and the Supabase Data API exposes no application tables.
11. **Authenticated, origin-bound APIs:** Identity comes only from the verified session, never from request bodies; state-changing requests must be same-origin; API responses are `private, no-store`; wallet challenges are random, single-use, five-minute, domain/account/network-bound, and rate limited.
12. **Bounded, authorization-bound execution:** Mainnet delegated execution is disabled; the only server signer is an optional, dedicated testnet agent account limited to 5 HBAR per swap whose key never leaves server memory; every submission is bound to an approver-authorized intent hash, checked again before submission, and never retried automatically.

AXIOM is designed to abstain whenever constraints cannot be proven feasible. This repository is under active development and makes no claim of completed external smart-contract security audits or production fund custody readiness.

---

## 14. Validation and Development Status

### Evaluation Approach

AXIOM 4.0 benchmarks will compare matched objectives, budgets, permissions, and starting balances across baseline automation vs. active EVSI investigation vs. challenger verification—measuring deadline completion, execution cost, telemetry spend, decision regret, recovery rate, and policy compliance. Simulated disruptions remain clearly labeled as simulations.

### Current Scope Matrix

| Status | Area |
| :--- | :--- |
| **Complete (Frontend + CI/CD)** | Onboarding flow, Overview dashboard, Intelligence Workspace, Objective Creation, Strategy Lab UI, Adversarial Digital Twin UI, Treasury Management, Execution UI, ENS Trust Center UI, Activity & Audit UI, Financial Settings, shared loading/empty/error states, streamlined GitHub Actions CI ([ci.yml](.github/workflows/ci.yml)) alongside native Vercel CD |
| **Complete (Backend Foundation)** | Server configuration & `/api/health` (04.01), PostgreSQL schema & transactional persistence (04.02), Supabase integration with runtime role, RLS, and Data API lockdown, Supabase Auth sessions, Hedera wallet ownership verification & workspace authorization (04.03) |
| **Complete (Orchestration)** | Treasury, objective & policy APIs (04.04), durable agent runs, leased tasks and private Realtime run events (04.05), classified financial memory, opt-in background monitoring and Supabase Cron scheduling (04.06) |
| **Implemented (Hedera DeFi, 05.01–05.02)** | Hedera SDK and Agent Kit read tools, SaucerSwap V1 liquidity and executable quotes (live-verified on testnet), authorized HBAR → USDC swap execution with independent Mirror Node settlement verification (one genuine testnet swap settled and verified; wallet-mode signing not yet tested with a real wallet) |
| **Implemented (Web3 Infrastructure, 05.03–05.08)** | Uniswap & Unichain V3/V4 quotes & bounded prepare, Mainnet-only USDT0 OFT + SaucerSwap V2 cross-chain tracking (testnet honestly marked unsupported), Ethereum L1 ENS trust (Draft ENSIP-25/26/31 labeled), x402 negotiation/SSRF guards, HCS audit commitments/Mirror verification, HCS-14 UAID + Draft EIP-8004 read inspection (migrations `0009` + live funded writes pending DB/key configuration) |
| **Implemented (Financial World Model, Phase 06)** | Deterministic Financial State (`world-state.ts`), Market & Executable Liquidity (`world-liquidity.ts`), Uncertainty & Scenario Risk (`world-uncertainty.ts`), Contextual Evidence (`world-evidence.ts`), Temporal Horizon & Critical Path (`world-temporal.ts`), Adaptive Calibration & Quarantine (`world-adaptive.ts`), Unified World Model & Scenario Demo (`world-model.ts`, migration `0010`) |
| **Implemented (Core Intelligence Engine, Phase 07)** | Neuro-Symbolic Objective Interpreter & `/v1/models`-verified Anthropic client (`llm.ts`), 13-check Capability Qualification & Bounded Symbolic Pareto Strategy Planner (`intelligence-planner.ts`), Dynamic Liquidity Horizon & 7-Scenario Adversarial Digital Twin with Reverse Stress Boundaries (`intelligence-twin.ts`), Exact Rational Bayesian EVSI & Marginal Information Portfolio Optimizer (`intelligence-evidence.ts`), Challenger Debate & Independent Constraint Verifier (`intelligence-proof.ts`), Minimax/Counterfactual Decision Regret & Observation-Attributed Adaptive Calibration (`intelligence-regret.ts`), Objective-Level Recovery Engine (`intelligence-recovery.ts`), Central Decision Pipeline with Bounded Evidence Reassessment, Controlled Demonstrations A–F, and Phase 09 Benchmark Fixtures (`intelligence-engine.ts`, `/api/workspaces/[id]/intelligence`, `IntelligenceDecisionPanel.tsx`, migration `0011`; live `ANTHROPIC_API_KEY`, `X402_FACILITATOR_URL`, `UNISWAP_API_KEY`, and `HCS_TOPIC_ID` remain optional/unset in local env) |
| **Implemented (Execution & Recovery, Phase 08)** | Multi-step DAG Execution Coordinator (`execution-coordinator.ts`), Scoped Authorization Binding, Mainnet Lock & Capital Reservation Safety (`execution-safety.ts`), Unichain -> Uniswap V3 -> USDT0 OFT -> Destination Verify -> SaucerSwap V2 Cross-Chain Coordination (`execution-cross-chain.ts`), 5-Protocol Independent Reconciliation & Historical Hedera Swap Verification `0.0.11746090@1796478490.550733161` (`execution-reconcile.ts`), Dynamic Partial-Settlement & Late-Arrival Recovery (`execution-recovery.ts`), Autonomous Lifecycle Controls & Headless Sweep (`execution-lifecycle.ts`), Central Execution Engine + Demonstrations A–G (`execution-engine.ts`, `/api/workspaces/[id]/execution-plans`, `ExecutionLifecyclePanel.tsx`, `monitoring.ts`, migration `0012`; live funded testnet broadcast & HCS write require configured `HEDERA_OPERATOR_ID`/`HEDERA_OPERATOR_KEY`/`HCS_TOPIC_ID`) |
| **Complete (Phase 09 Hardening, Benchmarks & Audit)** | `0013_security_hardening.sql` (HMAC-SHA256 `pg_net` dispatch, replay table, RLS sweep helper, `expire_agent_runs` isolation, `asset_snapshots.detail`, `obligations.priority`), P0–P2 security/math/Twin/Recovery remediations across `09.01`–`09.08`, expanded 32-scenario / 9-ablation benchmark (`tests/fixtures/benchmark-0906.mjs`, `tests/phase-0906.test.mjs` `8/8`), and live native Testnet/HCS verification (`tests/phase-0908.test.mjs` `6/6`) |

### Phase 09 Benchmark Methodology & Results

Reproducible via `node --import ./tests/helpers/register-alias.mjs tests/fixtures/benchmark-0906.mjs --write` and verified by `tests/phase-0906.test.mjs` (**`8/8` passed**).

- **Pre-Fix 15-Scenario Baseline (Preserved, `benchmark-results-0906.json` v1):** `baseline_rule_bot` achieved `35.71%` goal satisfaction (`-$4,196.80` net value, `0%` disrupted recovery) vs. pre-fix `axiom_full` `42.86%` goal satisfaction (`+$12,838.35` net value, `100%` recovery, `W/T/L = 0/15/0` vs. No-Twin/No-Challenger due to upstream Twin/Planner/snapshot defects fixed in Phase 09).
- **Post-Fix Expanded Benchmark (`benchmark-results-0906.json` v2 — `32` Scenarios, `9` Module Ablations):**

| Configuration | Goal Sat. (`%`) | Overall Sat. (`%`) | Net Value Preserved (`USD`) | Deadline Comp. (`%`) | Safety Viol. (`#`) | Abstention Acc. (`%`) | Mean Regret (`USD`) | Recovery (`%`) | Mean Runtime (`ms`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `baseline_rule_bot` | `33.33%` | `28.13%` | `-$68,706.50` | `28.13%` | `11` | `84.38%` | `$5,877.57` | `0.00%` | `1.043` |
| `axiom_no_horizon` | `96.30%` | `81.25%` | `$19,548.07` | `96.88%` | `1` | `100.00%` | `$3,119.61` | `100.00%` | `33.472` |
| `axiom_no_qualification` | `92.59%` | `78.13%` | `$109,164.88` | `90.63%` | `3` | `96.88%` | `$319.09` | `100.00%` | `27.154` |
| `axiom_no_twin` | `88.89%` | `75.00%` | `$111,236.77` | `90.63%` | `1` | `100.00%` | `$254.34` | `100.00%` | `19.037` |
| `axiom_no_recovery` | `85.19%` | `71.88%` | `$99,172.11` | `84.38%` | `2` | `96.88%` | `$631.36` | `0.00%` | `20.534` |
| `axiom_no_evidence_intel` | `96.30%` | `81.25%` | `$116,236.67` | `96.88%` | `0` | `100.00%` | `$98.09` | `100.00%` | `22.529` |
| `axiom_no_challenger` | `92.59%` | `78.13%` | `$110,247.67` | `90.63%` | `1` | `96.88%` | `$285.25` | `100.00%` | `22.722` |
| `axiom_no_evsi` | `96.30%` | `81.25%` | `$110,681.62` | `96.88%` | `0` | `100.00%` | `$271.69` | `100.00%` | `9.321` |
| `axiom_no_regret` | `96.30%` | `81.25%` | `$101,196.37` | `96.88%` | `0` | `100.00%` | `$568.10` | `100.00%` | `22.026` |
| `axiom_no_adaptive` | `92.59%` | `78.13%` | `$113,605.75` | `93.75%` | `0` | `100.00%` | `$180.31` | `100.00%` | `22.834` |
| **`axiom_full` (AXIOM 4.0)** | **`100.00%`** | **`84.38%`** | **`$119,375.67`** | **`100.00%`** | **`0`** | **`100.00%`** | **`$0.00`** | **`100.00%`** | `21.272` |

- **Paired Statistics (`axiom_full` vs. `baseline_rule_bot`, `N = 32`):** `W/T/L = 29/3/0`, mean delta `+$5,877.57`, exact sign `p = 0`, exact Wilcoxon `p = 0`, paired permutation `p = 0.00002`, 95% bootstrap CI `[+$2,959.59, +$11,179.00]`; `0` losses across all 9 module ablations (`100%` vs `33.33%` goal satisfaction, `38.9286` EVSI ROI vs `-1.0000` without EVSI).
- **Module `09.07` (`Config B` Standard ReAct LLM):** `BLOCKED: ANTHROPIC_API_KEY not configured` (7 identical JSON-schema tools verified fail-closed without fabricated LLM runs).
- **Compliance & Verified Limitations:** See [docs/phase-09-report.md](docs/phase-09-report.md) for the full Requirement-to-Code-to-Test Traceability Matrix against [AXIOM_4.0_Project_Proposal.docx](AXIOM_4.0_Project_Proposal.docx). Unset credentials (`ANTHROPIC_API_KEY`, `UNICHAIN_RPC_URL`, `UNISWAP_API_KEY`, `X402_FACILITATOR_URL`, `ENS_RPC_URL`, `SUPABASE_SERVICE_ROLE_KEY`) keep live external LLM/Unichain/x402/Supabase Advisor API paths fail-closed; `npm audit --omit=dev` reports `14` transitive alerts (`13` high, `1` moderate) inside Hedera/WalletConnect dependencies without a non-breaking upstream patch.

### Phase 09 Final Verification Gate

Verified sequentially after all final Phase 09 edits:
- `npm run lint`: **exit `0`** (`0` errors, `32` warnings).
- `npm run typecheck`: **exit `0`** (`next typegen && tsc --noEmit`).
- `npm test`: **exit `0`** (**`357/357` passed**, `0` failed, `0` skipped across `phase-0302`..`0908` and `unit-core`).
- `npm run build`: **exit `0`** (`31/31` static pages built).
- `npm run test:db`: parallel execution of `postgres.test.mjs` + `auth.test.mjs` hit transient Supabase session-pooler contention (`17` passed, `3` pool-busy `503` failures, `2` skipped, exit `1`); executed sequentially against live Supabase (`0013_security_hardening.sql`), `postgres.test.mjs` passed **`10/10`** (exit `0`) and `auth.test.mjs` passed **`10/10` (`2` skipped: SIWE URI config & `AXIOM_LIVE_SWAP=1` unset, exit `0`)** — combined **`20/22` passed, `0` failed, `2` skipped**.
- `npm run test:smoke`: **exit `0`** (`21` routes + `/api/health` returned HTTP `200`).

### Phase 08 Execution, Scoped Authorization & Recovery Model

- **Scoped Execution Authorization:** `APPROVERS` (`owner` | `approver`) authorize a deterministic SHA-256 `AuthorizationBindingSpec` (`policyId`, `policyVersion`, `objectiveRevision`, `strategyRevision`, `worldRevisionHash`, approved contracts, bounded allowance amounts, slippage limits, expiry) before `WRITERS` (`owner` | `operator`) can step execution. Mainnet operations fail closed (`assertMainnetExecutionDisabled`).
- **Crash-Window & Cross-Chain Safety:** Intent and `submission_attempts` state transition before external RPC/Mirror submission; uncertain/timeout outcomes move strictly to `reconciliation_required` (`submission_count` unchanged on retries, `in_flight` capital preserved, destination SaucerSwap V2 gated behind `destination-verify`).
- **Dynamic Recovery & Late Arrival Reconciliation:** Recovery replans strictly the remaining unmet settlement shortfall (`80` target with `55` confirmed -> `25` remaining) while excluding `in_flight` / `reconciliation_required` capital, cancelling unsubmitted recovery steps and releasing surplus allocations on late arrival (`handleLateArrivalReconciliation`) up to `MAX_RECOVERY_REVISIONS = 5`.
- **Retained Hedera Evidence:** Live Mirror Node verification of historical testnet swap `0.0.11746090@1796478490.550733161` is preserved and re-verified independently via `verifyHistoricalHederaSwapEvidence`.

---

## Project Vision & License

AXIOM moves institutional DeFi automation beyond brittle scripts toward bounded financial judgment: systems that anticipate settlement risk, price the value of evidence, stress-test assumptions, recover gracefully, and learn from reconciled outcomes.

**Intelligence before execution.**

See [LICENSE](LICENSE) for repository licensing.
