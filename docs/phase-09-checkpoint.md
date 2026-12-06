# AXIOM 4.0 — Phase 09 Final Remediation & Verification Checkpoint (Completed)

**Checkpoint Created**: 2026-12-06 11:52 IST  
**Finalized**: 2026-12-06 15:00 IST (**All Phase 09 tasks complete** — see authoritative final report at [docs/phase-09-report.md](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/docs/phase-09-report.md))  
**Base Commit**: `29ccaae59ae5f4925c1b630890c0b57c540ba89c` (`29ccaae`)  
**Master Audit Reference**: [docs/phase-09-report.md](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/docs/phase-09-report.md)  
**Original Proposal Reference**: [AXIOM_4.0_Project_Proposal.docx](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/AXIOM_4.0_Project_Proposal.docx)  
**Live PostgreSQL Schema**: `0013_security_hardening.sql` (applied via `npm.cmd run db:migrate`, exit `0`)

> **Final Status Note**: All Steps 1–5 below have since been executed and verified in full (Groups `1`–`15` merged, `tests/phase-0906.test.mjs` `8/8` passed on `32` scenarios / `9` ablations, native `LIVE 09.08` Testnet swap + HCS verified `6/6` at `0.45956921 HBAR`, `npm test` `357/357` passed, `lint`/`typecheck`/`build`/`test:smoke` exit `0`, sequential `test:db` `20/22` pass / `0` fail / `2` skipped). Section 4.3 below preserves the pre-fix `15`-scenario baseline for historical comparison; final tables and traceability live in [docs/phase-09-report.md](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/docs/phase-09-report.md).

---

## 1. Executive Status Summary

- **Done & Merged into Parent Workspace (`5/6` Repair Agents + Lead Group 4 + Cross-Module Wiring)**:
  - **Lead (Group 4 + Integration)**: Forward DB migration `0013_security_hardening.sql` implemented, verified locally in PGlite, and applied to the live Supabase DB; HMAC-SHA256 scheduler dispatch + atomic DB/in-memory replay protection (`POST /api/agent/process`); `obligations.priority` (`1..100`, default `50`) wired into schema, `store.ts`, and obligation API routes; `intelligence-evidence.ts` hard budget precedence fixed; `tests/phase-0908.test.mjs` live block updated to use the native autonomous execution handler without `submitHook`; `tests/integration/auth.test.mjs` updated for HMAC dispatch headers + static Bearer rejection.
  - **Repair Agent 01 (Groups 5, 6, 7)**: Merged and verified (`25/25` in `tests/phase-0901.test.mjs`).
  - **Repair Agent 02 (Groups 1, 2, 8, 9)**: Merged and verified (`20/20` in `tests/phase-0902.test.mjs`).
  - **Repair Agent 03 (Groups 3, 10, 11)**: Merged and verified (`17/17` in `tests/phase-0903.test.mjs`, `7/7` in `tests/phase-0804.test.mjs`, `5/5` in `tests/phase-0805.test.mjs`).
  - **Repair Agent 04 (Group 12)**: Merged and verified (`34/34` in `tests/phase-0904.test.mjs` including `22/22` frozen unseen scenarios after Lead's `unseen-18` EVSI fix; `22/22` in `phase-0701`/`0703`/`0705`/`0707`; `17/17` in `phase-0702`/`0704`/`0706` in W04 prior to W05 merge).
  - **Repair Agent 06 (Group 13)**: Merged and verified (`5/5` offline tests in `tests/phase-0908.test.mjs`, `11/11` across `phase-0804`/`0807`, `15/15` across `0908`/`0805`/`0806`).
- **Remaining Active Work**:
  - **Repair Agent 05 (Groups 14, 15 + 30+ Scenario / 9-Ablation Benchmark)** is the ONLY unmerged subagent (`27033c6b-d823-4373-b288-d6059b2d8fcc`). Its code diffs exist inside its `share` worktree (`C:\Users\UJJWAL KUMAR\.gemini\antigravity\worktrees\f1b43788-0e02-4d5c-93c8-af36ea9c0710\subagent-Repair-Agent-05-Timing---Benchmarks-phase09-specialist-78ea9945`) and its latest task (`task-393`) already passed `npm run typecheck` and `Group 15`, while `Group 14` failed in `tests/phase-0906.test.mjs` (`evaluateFundingTimingComparison`).
  - Pending post-merge execution steps on the unified parent workspace: merge `W05`, execute the expanded `>= 30`-scenario + `9`-ablation benchmark (`tests/fixtures/benchmark-0906.mjs`), run `tests/phase-0906.test.mjs`, run ONE bounded live native Hedera Testnet test (`AXIOM_RUN_LIVE_0908=1`, `<= 1 HBAR`, without `submitHook`), run the Section 11 full verification gate (`lint`, `typecheck`, `npm test`, `test:db`, `build`, `test:smoke`), and update `docs/phase-09-report.md` & `README.md`.

---

## 2. Detailed Status by Prompt Requirement & Remediation Group

### 2.1 Remediation Groups 1–15 Status Matrix

| Group | Domain | Owner | Status | Modified Files (Parent Repo) | Latest Observed Test Verification |
|---|---|---|---|---|---|
| **1** | Evidence authenticity & ECDSA metadata validation (`09.02`) | Agent 02 | **Done & Merged** | `src/lib/server/world-evidence.ts` | `tests/phase-0902.test.mjs`: **20/20 passed** |
| **2** | Concurrent x402 payment & intelligence budget races (`09.02`) | Agent 02 | **Done & Merged** | `src/lib/server/x402.ts` | `tests/phase-0902.test.mjs`: **20/20 passed** |
| **3** | Settlement accounting, non-intermediate filter, timely deadline (`09.03`) | Agent 03 | **Done & Merged** | `src/lib/server/execution-reconcile.ts`, `src/lib/server/intelligence-recovery.ts` | `tests/phase-0903.test.mjs`: **17/17 passed** |
| **4** | DB hardening migration `0013`, HMAC scheduler auth, RLS, deps | Lead | **Done (Live DB + App)** | `db/migrations/0013_security_hardening.sql`, `src/lib/server/db.ts`, `src/app/api/agent/process/route.ts`, `src/lib/server/monitoring.ts`, `src/lib/server/agent.ts`, `src/lib/server/treasury.ts`, `src/lib/server/execution-lifecycle.ts`, `src/lib/server/store.ts`, obligation API routes, `tests/phase-0406.test.mjs`, `tests/integration/auth.test.mjs` | `phase-0405/0406/0501/0807`: **38/38 passed**; live `db:migrate` `0013`: **exit 0**; live SQL catalog check clean; `test:db` needs rebuild + rerun |
| **5** | Daily spend limits, cross-channel encumbrances, non-stablecoin valuation (`09.01`) | Agent 01 | **Done & Merged** | `src/lib/server/execution-safety.ts`, `src/lib/server/store.ts`, `src/lib/server/execution-lifecycle.ts`, `tests/phase-0901.test.mjs` | `tests/phase-0901.test.mjs`: **25/25 passed** |
| **6** | Authorization mode, dual-control, revocation, post-precheck accounting (`09.01`) | Agent 01 | **Done & Merged** | `src/lib/server/execution-safety.ts`, `src/lib/server/execution-coordinator.ts`, `src/lib/server/execution.ts`, `src/lib/server/execution-lifecycle.ts` | `tests/phase-0901.test.mjs`: **25/25 passed** |
| **7** | Policy import & status transition validation (`09.01`) | Agent 01 | **Done & Merged** | `src/lib/server/store.ts` | `tests/phase-0901.test.mjs`: **25/25 passed** |
| **8** | Provider revocation propagation, memory historical vs current validity (`09.02`) | Agent 02 | **Done & Merged** | `src/lib/server/memory.ts`, `src/lib/server/world-model.ts`, `src/lib/server/world-state.ts`, `src/lib/server/ens.ts` | `tests/phase-0902.test.mjs`: **20/20 passed** |
| **9** | SSRF (128-bit IPv6, NAT64, redirects, `.localhost`), ENS identity, sanitizer (`09.02`) | Agent 02 | **Done & Merged** | `src/lib/server/contracts.ts`, `src/lib/server/agent-identity.ts`, `src/lib/server/uniswap.ts`, `src/lib/server/ens.ts` | `tests/phase-0902.test.mjs`: **20/20 passed** |
| **10** | Empirical risk calibration & tail outcome preservation (`09.03`) | Agent 03 | **Done & Merged** | `src/lib/server/world-adaptive.ts` | `tests/phase-0903.test.mjs`: **17/17 passed** (`#4.4` pass) |
| **11** | Recovery accounting opening balance & timely acquisitions (`09.03`/`09.04(b)`) | Agent 03 | **Done & Merged** | `src/lib/server/execution-recovery.ts`, `src/lib/server/intelligence-recovery.ts` | `09.04(b)` & `09.03`: **passed** |
| **12** | Symbolic planner, Digital Twin causal stress, Proof & EVSI budget order (`09.04`/`09.05`) | Agent 04 + Lead | **Done & Merged** | `src/lib/server/intelligence-planner.ts`, `src/lib/server/intelligence-proof.ts`, `src/lib/server/intelligence-twin.ts`, `src/lib/server/intelligence-evidence.ts`, `tests/phase-0904.test.mjs` | `tests/phase-0904.test.mjs`: **34/34 passed** (`22/22` unseen + `10/10` adversarial + integrity + NL-Live); `tests/phase-0703.test.mjs`: **7/7 passed** |
| **13** | Native Hedera autonomous execution without `submitHook` & atomic Phase D (`09.08`) | Agent 06 + Lead | **Done Offline; Live Pending** | `src/lib/server/execution-engine.ts`, `src/lib/server/execution-lifecycle.ts`, `src/lib/server/execution-reconcile.ts`, `tests/phase-0908.test.mjs` | Offline `tests/phase-0908.test.mjs` + `0804` + `0805`: **17/17 passed**; **LIVE `AXIOM_RUN_LIVE_0908=1` NOT YET RUN** |
| **14** | Temporal immediate/staged/deferred funding comparison & opportunity cost (`09.06`) | Agent 05 | **In Progress (`W05`)** | Worktree `$w05`: `src/types/*`, `src/lib/server/world-temporal.ts`, `src/lib/server/intelligence-engine.ts`, `tests/phase-0906.test.mjs` | `task-393` (`W05`): `typecheck` passed; `Group 14` failed assertion in `tests/phase-0906.test.mjs` (under repair) |
| **15** | Priority-aware competing obligation scheduling & contention (`0013` + `world-temporal`) | Lead + Agent 05 | **DB/API Merged; Planner in `W05`** | Parent: `0013_security_hardening.sql`, `store.ts`, `obligations` API routes; Worktree `$w05`: `world-temporal.ts`, `src/types/*` | `task-393` (`W05`): `Group 15` **passed** (`70833.0361ms`); pending merge to parent + E2E check |

---

## 3. Exact Work Completed So Far (Verified File-by-File)

### 3.1 Lead Infrastructure, Schema & Cross-Module Fixes (Group 4 + Integration)
- **[db/migrations/0013_security_hardening.sql](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/db/migrations/0013_security_hardening.sql)** & **[src/lib/server/db.ts](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/src/lib/server/db.ts)**:
  - `SCHEMA_VERSION` updated to `"0013_security_hardening.sql"`.
  - Added `asset_snapshots.detail jsonb default '{}'::jsonb` and `obligations.priority integer default 50 check (priority between 1 and 100)` + index.
  - Added `scheduler_state` expiry/consumed/signature metadata columns and `scheduler_dispatch_replay` table.
  - Implemented pure-SQL RFC 2104 `axiom_private.hmac_sha256` (byte-for-byte parity verified in PGlite against Node `crypto.createHmac`), secret-free `axiom_private.dispatch_sweep()`, `axiom_private.is_authorized_scheduler_ctx()`, dependency-ready `axiom_private.sweep_backlog()` preserving `0008`, `axiom_private.list_active_execution_plans_for_sweep` (preferring non-authorizing workspace writer for dual control), tightened `axiom_private.expire_agent_runs`, and `axiom_private.record_verified_scheduler_dispatch`.
- **[src/app/api/agent/process/route.ts](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/src/app/api/agent/process/route.ts)**:
  - Enforces short-lived HMAC-SHA256 signature verification (`X-Axiom-Dispatch-Id`, `X-Axiom-Timestamp` within `+-120s`, `X-Axiom-Path: /api/agent/process`, `X-Axiom-Signature`), explicitly returns `401` on static `Bearer` tokens, and performs atomic DB + in-memory replay protection.
- **[src/lib/server/monitoring.ts](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/src/lib/server/monitoring.ts)**, **[src/lib/server/agent.ts](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/src/lib/server/agent.ts)**, **[src/lib/server/treasury.ts](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/src/lib/server/treasury.ts)**, **[src/lib/server/execution-lifecycle.ts](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/src/lib/server/execution-lifecycle.ts)**:
  - Sets `set_config('axiom.scheduler_auth', 'sweep', true)` on authorized scheduler transactions; switches `sweepActiveExecutionPlans` to `list_active_execution_plans_for_sweep`; persists `{ tokenAssociated, associatedTokenCount }` on `asset_snapshots.detail`.
- **[src/lib/server/store.ts](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/src/lib/server/store.ts)**, **[src/app/api/workspaces/[id]/obligations/route.ts](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/src/app/api/workspaces/%5Bid%5D/obligations/route.ts)**, **[src/app/api/workspaces/[id]/obligations/[obligationId]/route.ts](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/src/app/api/workspaces/%5Bid%5D/obligations/%5BobligationId%5D/route.ts)**:
  - Wired validated integer `priority` (`1..100`, default `50`) in `ObligationInput`, `createObligation`, `updateObligation`, and `POST`/`PATCH` API routes.
- **[src/lib/server/intelligence-evidence.ts](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/src/lib/server/intelligence-evidence.ts#L503-L526)**:
  - Prioritized hard `withinBudget === false` check ahead of soft `redundantOverlap` / EVSI checks so over-budget paid probes return `"skip_over_budget"` consistently across multi-round portfolio sweeps.
- **[tests/phase-0908.test.mjs](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/phase-0908.test.mjs#L611-L770)** & **[tests/integration/auth.test.mjs](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/integration/auth.test.mjs#L292-L336)**:
  - Replaced the `LIVE 09.08` injected `submitHook` with native `engine.stepPlan` autonomous execution and HCS topic `0.0.11756615` reuse check.
  - Updated `auth.test.mjs` background sweep integration test to send signed HMAC headers and assert static `Bearer` returns `401`.

### 3.2 Agent 05 Current Worktree State & Last Task (`27033c6b`)
- **Agent 05 Worktree**: `C:\Users\UJJWAL KUMAR\.gemini\antigravity\worktrees\f1b43788-0e02-4d5c-93c8-af36ea9c0710\subagent-Repair-Agent-05-Timing---Benchmarks-phase09-specialist-78ea9945`
- **Modified Tracked Files in `$w05` (`git diff --stat`)**:
  - `src/lib/server/intelligence-engine.ts` (`+90 / -9` lines)
  - `src/lib/server/world-temporal.ts` (`+901` lines net)
  - `src/types/finance.ts` (`+13` lines — `priority?: number` on `ObligationRecord` and `ObligationInput`)
  - `src/types/intelligence.ts` (`+6` lines — `prioritySummary` and `fundingTimingComparison` fields)
  - `src/types/world-model.ts` (`+78` lines — `FundingTimingMode`, `FundingTimingComparison`, `PrioritySchedulingSummary`, etc.)
- **Updated Untracked Test / Benchmark Files in `$w05`**:
  - `tests/fixtures/benchmark-0906.mjs`, `tests/phase-0906.test.mjs`
- **Last Task Observed (`task-393` at 2026-12-06 11:52 IST)**:
  - `npm run typecheck` (`next typegen && tsc --noEmit`): **PASSED**
  - `Group 15` (`priority validation, deadline ASC / priority DESC tie-break, and contention displacement (100 vs 10)`): **PASSED** (`70833.0361ms`)
  - `Group 14` (`evaluateFundingTimingComparison`): **FAILED** (`task-393` still executing `phase-0605.test.mjs` & `phase-0707.test.mjs` after Group 14 failure)

---

## 4. Verification Already Executed in Parent Repo vs Pending

### 4.1 Live Supabase Database Security Checks (Executed After `0013` Migration)
- `npm.cmd run db:migrate`: **exit `0`**, applied `0013_security_hardening.sql` at `2026-12-06T06:11:02.007Z`.
- Read-only live PostgreSQL catalog audit:
  - Public tables with `rowsecurity = false`: `[]` (**0**)
  - `role_table_grants` in `public` for `anon` or `authenticated`: `[]` (**0**)
  - `SECURITY DEFINER` functions in `public` / `axiom_private`: **14 functions**, all in `axiom_private`, all with `search_path=""` pinned.
  - Limitation observed honestly: `cron.job` query (`permission denied for schema cron`) and official Supabase Security Advisor API require privileged/service-role/Management API access (`SUPABASE_SERVICE_ROLE_KEY` unset).
- `npm.cmd run test:db` (`task-3261` BEFORE rebuilding `.next` and BEFORE updating `auth.test.mjs`):
  - `tests/integration/postgres.test.mjs`: **10/10 passed** (including `schema on the real server is current`, concurrency locks, RLS isolation, Data API `401`).
  - `tests/integration/auth.test.mjs`: **8 passed, 2 skipped (`Web3 sign-in` SIWE URI config, `AXIOM_LIVE_SWAP=1`), 2 failed** — failure 1 on concurrent pool test (`503 Database is busy; retry shortly` under parallel `postgres` + `auth` pool contention), failure 2 on background sweep test (`auth.test.mjs` was still sending Bearer against the stale `.next` build; `auth.test.mjs` has since been updated for HMAC and awaits rebuild + rerun).

### 4.2 Focused Regression Suites Verified in Parent Repo (Pre-Agent-05 Merge)
- `phase-0405`, `phase-0406`, `phase-0501`, `phase-0807`: **38/38 passed, 0 failed, 0 skipped** (`task-3034`).
- `phase-0901`, `phase-0902`, `phase-0806`: **50/50 passed, 0 failed, 0 skipped** (`task-3087`).
- `phase-0908` (offline), `phase-0805`, `phase-0804`: **17/17 passed, 0 failed, 0 skipped** (`task-3118`).
- `phase-0703`, `phase-0903`, `phase-0904` (`22/22` unseen + `10/10` adversarial): **58/58 passed, 0 failed, 0 skipped** (`task-3209`).
- Offline `phase-0908` (post native `LIVE 09.08` edit): **5/5 passed, 0 failed, 0 skipped** (`task-3248`).

### 4.3 Pre-Fix Benchmark Baseline Preserved (`benchmark-results-0906.json`, v1, 15 scenarios)
Preserved prior to re-running the expanded `>= 30`-scenario post-fix benchmark:
- `baseline_rule_bot`: `35.71%` goal satisfaction (`33.33%` overall), `-$4,196.80` net value preserved, `33.33%` deadline compliance, `0%` disrupted recovery.
- `axiom_no_twin`: `42.86%` goal satisfaction (`40%` overall), `+$12,838.35` net value preserved, `100%` disrupted recovery.
- `axiom_no_evsi`: `42.86%` goal satisfaction, `+$12,802.85` net value preserved.
- `axiom_no_challenger`: `42.86%` goal satisfaction, `+$12,838.35` net value preserved.
- `axiom_full`: `42.86%` goal satisfaction (`40%` overall), `+$12,838.35` net value preserved, `+$0` delta vs No-Twin / No-Challenger (`W/T/L = 0/15/0`), `0%` (`-1`) info acquisition ROI due to pre-fix upstream Twin/Proof/Planner defects now fixed.
- `module0907ConfigB`: **BLOCKED** (`ANTHROPIC_API_KEY` unset; `7` ReAct tools verified fail-closed without fabricated LLM numbers).

### 4.4 External Environment & Production Audit Limitations (Unchanged)
- **Configured**: `AXIOM_ENVIRONMENT`, `DATABASE_URL`, `DATABASE_MIGRATION_URL`, `DATABASE_CA_CERT`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `HEDERA_AGENT_EXECUTION` (`"testnet"`), `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY`, `CRON_SECRET`.
- **Unset (Blocked Live Paths Reported Honestly)**: `ANTHROPIC_API_KEY`, `AXIOM_AGENT_MODEL`, `HCS_TOPIC_ID`, `UNICHAIN_RPC_URL`, `UNISWAP_API_KEY`, `ENS_RPC_URL`, `X402_FACILITATOR_URL`, `AXIOM_APP_URL`, `AXIOM_SWEEP_SCHEDULE`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`.
- **Production Dependencies (`npm audit --omit=dev`)**: `14` alerts (`0` critical, `13` high, `1` moderate) inside transitive Hedera/WalletConnect packages (`@hashgraph/hedera-agent-kit` has no upstream fix; auto-fix breaks `@hashgraph/hedera-wallet-connect` via semver-major downgrade).

---

## 5. Remaining Tasks & Exact Next Instructions (Execute Sequentially)

All remaining work after Agent 05 finishes (or merges) fits cleanly into **5 deterministic steps**:

### Step 1 — Complete & Merge Repair Agent 05 (`W05`)
1. Inspect Agent 05 (`27033c6b`) final output on `Group 14` (resolve any remaining `evaluateFundingTimingComparison` unit expectation or bug in `world-temporal.ts` / `phase-0906.test.mjs`).
2. Merge `$w05` changes cleanly into the parent repository:
   - `src/lib/server/intelligence-engine.ts`
   - `src/lib/server/world-temporal.ts`
   - `src/types/finance.ts`, `src/types/intelligence.ts`, `src/types/world-model.ts`
   - `tests/fixtures/benchmark-0906.mjs`, `tests/phase-0906.test.mjs`
3. Check `world-state.ts` if needed to confirm `obligations.priority` loads cleanly from `obligations` rows into `FinancialStateSnapshot`, and run:
   ```powershell
   node --import ./tests/helpers/register-alias.mjs --test tests/phase-0605.test.mjs tests/phase-0702.test.mjs tests/phase-0707.test.mjs tests/phase-0903.test.mjs tests/phase-0904.test.mjs
   ```

### Step 2 — Run Post-Fix Expanded (`>= 30` Scenarios + `9` Ablations) Benchmark (`09.06`)
1. Execute the benchmark script to regenerate post-fix `tests/fixtures/benchmark-results-0906.json` (remember pre-fix `15`-scenario metrics are preserved in Section 4.3 above and in `docs/phase-09-report.md`).
2. Verify all `>= 30` scenarios + all `9` intelligence module ablations + paired statistical tests + Section 9 dominance criteria:
   ```powershell
   node --import ./tests/helpers/register-alias.mjs tests/fixtures/benchmark-0906.mjs
   node --import ./tests/helpers/register-alias.mjs --test tests/phase-0906.test.mjs
   ```

### Step 3 — Run ONE Bounded Live Native Hedera Testnet Verification (`09.08`)
1. Verify operator Testnet balance beforehand, ensure **no concurrent live Testnet transactions** run, and execute ONE bounded (`<= 1 HBAR`, default `0.2 HBAR`) live swap + Mirror verification + HCS audit anchor on topic `0.0.11756615` via the **native autonomous path (NO `submitHook`)**:
   ```powershell
   $env:AXIOM_RUN_LIVE_0908="1"
   node --import ./tests/helpers/register-alias.mjs --test tests/phase-0908.test.mjs
   Remove-Item Env:AXIOM_RUN_LIVE_0908
   ```
2. Record exact live `txId`, `mirrorTxId`, HashScan explorer URL, charged HBAR fee, actual swapped input/USDC output, `auditRecordId` emitted natively by Phase D, HCS sequence number, and Mirror verification status (printing zero private keys).

### Step 4 — Mandatory Final Verification Gate (Run After Final Code Edit)
Run sequentially and record exact passed / failed / skipped counts for every command:
```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd run test:db
npm.cmd run test:smoke
```
*(Note: run `npm.cmd run build` BEFORE `npm.cmd run test:db` because `tests/integration/auth.test.mjs` boots `next start` against `.next/`. If `test:db` still hits Supabase session pooler contention when `auth.test.mjs` and `postgres.test.mjs` execute in parallel, capture `npm.cmd run test:db` verbatim and also verify sequential individual execution of `postgres.test.mjs` and `auth.test.mjs` to isolate transient pool saturation without hiding results.)*

### Step 5 — Finalize Documentation & Deliver Final Report
1. Update [docs/phase-09-report.md](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/docs/phase-09-report.md) with:
   - Requirement-to-code-to-test traceability matrix (`AXIOM_4.0_Project_Proposal.docx` + 9 intelligence modules + 12 gaps -> source files -> test assertions).
   - Final status of all 15 remediation groups (`P0`–`P2`) + `0013_security_hardening.sql` + live SQL security checks + Supabase Security Advisor limitation.
   - Pre-fix (`15`-scenario) vs Post-fix (`>= 30`-scenario, `9`-ablation) benchmark comparison + honest `09.07 Config B` blocked status.
   - Genuine native Testnet transaction evidence (`09.08`) + exact final regression counts.
2. Update `README.md` accurately with Phase 09 architecture, benchmark results, live on-chain evidence, and verified limitations.
3. Deliver the final 8-part completion report without pushing to GitHub, deploying, or starting Phase 10.
