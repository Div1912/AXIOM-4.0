# AXIOM 4.0 — Phase 09: Security, Financial Verification, Benchmarks & On-Chain Audit Master Report

**Date**: 2026-12-06  
**Repository Baseline**: `29ccaae` (`Phase 08` pulled from `origin/main`; live DB migrated through `0012_execution_recovery.sql`)  
**Scope**: Complete Phase 09 evaluation across Modules `09.01`–`09.08`, Section 11 Original Proposal Compliance & 12-Gap Audit, Lead Infrastructure Audit, consolidated `P0`–`P2` remediation blueprint, and full step-by-step remaining execution instructions.

---

## 1. Executive Summary & Current Checkpoint

All **6 Phase 09 specialist agents** completed their focused inspections, constructed dedicated reproducible suites under `tests/`, verified controls against PGlite/Node/live Hedera Testnet Mirror Node & Hedera Testnet SDK, and submitted their structured findings without editing shared `src/` or `db/` files.

### Baseline State Observed Before Specialist Audit
- **Baseline Regression (`npm test`)**: `248` tests, `248` passing, `0` failing, `0` skipped.
- **Live PostgreSQL Schema**: Applied `0012_execution_recovery.sql` via `npm run db:migrate` (exit `0`).
- **Environment Configuration Audit (`.env.local`, boolean status only — zero secret values exposed)**:
  - **Configured (`true`)**: `AXIOM_ENVIRONMENT`, `DATABASE_URL`, `DATABASE_MIGRATION_URL`, `DATABASE_CA_CERT`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `HEDERA_AGENT_EXECUTION` (`"testnet"`), `HEDERA_OPERATOR_ID`, `HEDERA_OPERATOR_KEY`, `CRON_SECRET`.
  - **Unset (`false`)**: `ANTHROPIC_API_KEY`, `AXIOM_AGENT_MODEL`, `HCS_TOPIC_ID`, `UNICHAIN_RPC_URL`, `UNISWAP_API_KEY`, `ENS_RPC_URL`, `X402_FACILITATOR_URL`, `AXIOM_APP_URL`, `AXIOM_SWEEP_SCHEDULE`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`.
- **Dependency Security Audit (`npm audit --omit=dev --json`)**: `14` production vulnerabilities (`0` critical, `13` high, `1` moderate) — centered in transitive Hedera/WalletConnect dependencies (`@hashgraph/hedera-agent-kit` [`fixAvailable: false`], `@hashgraph/hedera-wallet-connect`, `@reown/appkit*`, `@walletconnect/ethereum-provider`, `ethers`, `ws`, `zod`).

### Phase 09 Specialist Run Scorecard (Pre-Fix Discovery State)

| Module | Owner | Exclusive Artifact(s) | Latest Command Result | Summary of Findings |
| :--- | :--- | :--- | :--- | :--- |
| `09.01` Spending Limits & Auth | Agent 01 | `tests/phase-0901.test.mjs` | **25** tests: **8 pass / 17 fail** (`[DEFECT]`) | Confirmed `execution-lifecycle.ts` RLS sweep blindspot, `binding.mode` fallback bypass, post-precheck attempt drop, daily-limit TOCTOU/cross-channel/erasure bypasses, non-cumulative objective CapEx, non-stablecoin `0` valuation, `importLocalWorkspace` / status-only validation bypasses, `listObjectives` missing `requireRole`, `expire_agent_runs` count leak, `0007` `pg_net` plaintext bearer header. |
| `09.02` Provider Revocation & Evidence | Agent 02 | `tests/phase-0902.test.mjs` | **20** tests: **8 pass / 12 fail** (`[DEFECT]`) | Confirmed `verifyRecordAuthenticity` null-metadata ECDSA bypass, Step-3 x402 objective-budget race, 15s stale world-model cache + `moduleMemory` bypass on revoked providers, `operator` price/scope escalation on authorized providers, forward-only ENS spoofing, SSRF trailing-dot / hex IPv6-mapped IPv4 / `fe80::/10` / `ens.ts` `302` redirect gaps, and sanitizer nested-tag / `NaN` JSON / header bypasses. |
| `09.03` Financial Math & Units | Agent 03 | `tests/phase-0903.test.mjs` | **17** tests: **12 pass / 5 fail** (4 leaf `[DEFECT]`s + parent `5.1`) | Exact BigInt/EVSI/Wilson/Brier/regret/critical-path math passes; caught cross-chain `uniswap-swap` double-count in `intelligence-recovery.ts`, post-deadline external settlement completion in `execution-reconcile.ts`, reverted/tail survivorship bias in `world-adaptive.ts`, and `analyzeDynamicLiquidityHorizon` failing to subtract `$25k` `currentlyAvailable`. |
| `09.04` & `09.05` Adversarial & Unseen | Agent 04 | `tests/fixtures/unseen-objectives-0905.mjs`, `tests/phase-0904.test.mjs` | **34** tests: **22 pass / 12 fail** (`9/10` adv., `11/22` unseen, `09.05-NL-Live` pass) | Confirmed twin latency compounding (`+600s` per node -> `+1800s`) and `-25%` `partial_capital_availability` haircut self-blocking valid strategies (even `no_action`), recovery baseline shortfall drop (`70M` vs `50M`), `"uniswap-swap"` policy union mismatch, chunk duplicate allocations / `dependsOn` / `reconcile` cap failures, `min_treasury_reserve` HBAR/USDC mismatch. Live NL LLM **BLOCKED** (`ANTHROPIC_API_KEY` unset; fail-closed verified). |
| `09.06` & `09.07` Benchmarks & Standard LLM | Agent 05 | `tests/fixtures/benchmark-0906.mjs`, `tests/fixtures/benchmark-results-0906.json`, `tests/phase-0906.test.mjs` | **6** tests: **6 pass / 0 fail / 0 skip** (`15` multi-step scenarios) | AXIOM Full (`42.86%` goal sat., `+$12,838.35` net value, `100%` disrupted recovery) beat Baseline (`35.71%`, `-$4,196.80`, `0%` recovery) and No-EVSI (`+$12,802.85`), while upstream twin/cap/capability bugs tied `axiom_full` with No-Twin/No-Challenger on 8 middle scenarios (`W/T/L = 0/15/0`). Module `09.07` Config B **BLOCKED** (`ANTHROPIC_API_KEY` unset); 7-tool ReAct mock harness verified fail-closed separately. |
| `09.08` Live On-Chain Testing | Agent 06 | `tests/phase-0908.test.mjs` | Offline **4/4 pass**; Live Testnet swap + HCS verified (`0.65226692 HBAR`) | Independently verified historical tx `0.0.11746090@1796478490.550733161`, ran genuine SaucerSwap V1 `0.20 HBAR -> 9831 USDC` swap (`0.0.11746090@1796531242.531230891`), created HCS topic `0.0.11756615` & verified anchor seq `1`; exposed missing native `local-swap` handler in `execution-engine.ts` (`agent` mode), premature `completed` status skipping Phase D `auditRecordId`, `execution_id = null` on DAG allocations/observations, and missing `asset_snapshots.detail`. |

---

## 2. Complete Original Phase 09 Prompt Instructions & Acceptance Rules

This section preserves every directive from the Phase 09 specification so no requirement or constraint can be forgotten during Lead implementation and final sign-off.

### 2.1 Core Mission & Integrity Rules (Sections 1–3)
1. **Eight Mandatory Roadmap Modules**:
   - `09.01`: Spending limits and authorization.
   - `09.02`: Provider revocation tests.
   - `09.03`: Financial calculation unit tests.
   - `09.04`: Adversarial financial scenarios.
   - `09.05`: Unseen objective tests.
   - `09.06`: Conventional bot comparison.
   - `09.07`: Standard LLM agent comparison.
   - `09.08`: Actual on-chain execution testing.
2. **Additional Original Proposal Compliance Review**: Perform a full Section 11 compliance review against the original AXIOM 4.0 proposal across these eight modules, checking all 9 intelligence modules and the 12 explicit potential gaps.
3. **Truthfulness & Rigor Non-Negotiables**:
   - The objective is NOT to inflate passing counts; it is to prove financial correctness, security, intelligence, feature completeness, and measurable decision quality.
   - Find and fix actual implementation defects and missing planned functionality.
   - **NEVER** remove features, weaken constraints, replace real functionality with mocks to make tests pass, fabricate metrics/balances/fees/quotes/transaction hashes/HCS anchors/LLM runs, weaken tests/assertions, or bypass TLS.
   - Do **NOT** treat historical Hedera transaction `0.0.11746090@1796478490.550733161` as proof that the current intelligence-driven pipeline works.
   - Do **NOT** rebuild completed Phases 01–08; do **NOT** push to GitHub or deploy without explicit user approval.
4. **Execution & Wallet Safety Protocol**:
   - Lead owns shared contracts, original proposal compliance, shared fixtures, dependencies, migrations, live transaction coordination, cross-module fixes, and final regression/acceptance.
   - Specialists own exclusive test/benchmark files and inspect shared code read-only without modifying `src/` or `db/`.
   - Never allow multiple agents to mutate the same live database or spend from the same funded wallet concurrently. Bound live Testnet experiments to tiny capital (`<= 1 HBAR`) and never print secrets.
   - Keep working when external credentials (`ANTHROPIC_API_KEY`, `UNICHAIN_RPC_URL`, `X402_FACILITATOR_URL`, `SUPABASE_SERVICE_ROLE_KEY`) are absent, reporting blocked live verifications explicitly.

### 2.2 Module-Specific Prompt Requirements (Sections 5–10)
- **Section 5 (`09.01` — Spending Limits & Authorization)**: Authorized security audit across Next.js APIs, restricted DB role `axiom_app`, financial authorization, execution coordinator, adapters, policies, Supabase RLS, CSRF/CORS, auth/session boundaries, IDOR, negative/zero/overflow bounds, split-operation cap bypass, concurrent TOCTOU races, emergency stop, revoked/expired auth, self-approval/self-execution, `CRON_SECRET`, `pg_net` header secrecy, `SECURITY DEFINER`/`search_path`, Realtime topic isolation, and production dependencies (`npm audit`).
- **Section 6 (`09.02` — Provider Revocation & Evidence Security)**: Immediate revocation blocking new probes/purchases, cached world-model hits, stale evidence reuse, in-flight/approved x402 settlements, and strategy proof; prompt-injection/XSS/SVG/base64/oversized/malformed-JSON/unverified-weight defenses; ENS forged signatures, wrong signer, forward-only DNS/ENS mismatch, draft vs finalized ENSIP labeling; SSRF including HTTP `301/302/307/308` redirects, IPv4-mapped IPv6, trailing dots, metadata IPs, DNS rebinding, TLS cert verification; x402 payment-before-verification & budget cap races.
- **Section 7 (`09.03` — Financial Calculation Unit Tests)**: BigInt precision, 256-bit/`MAX_SAFE_INTEGER`, decimal rescaling (`6 <-> 8 <-> 18`) with adversarial rounding (`ceil` inputs/fees, `floor` min outputs), invalid input & incompatible-asset rejection, encumbrance/in-flight/reserve subtraction, mandatory Treasury scenarios (`20+30+50=100`, 1% shortfall `49.50 -> 500_000`, ETA after `10m` excluded, post-deadline arrival must NOT complete), mandatory EVSI (`A: $20/$600, B: $100/$100, P=0.2, TPR=0.9, TNR=0.9` vs rational reference + edge cases), Wilson 95% intervals, quantile estimation, `<10` sample threshold, Brier score chronological `75%/25%` split, minimax regret, tail failure preservation (no survivorship quarantine), Obligation schedule (`$25k` vs `$20k@30m, $35k@4h, $45k@24h -> $75k` cumulative shortfall, no premature liquidation), and CPM critical path bounds.
- **Section 8 (`09.04` & `09.05` — Adversarial Scenarios & Unseen Objectives)**:
  - `09.04`: Liquidity shock/zero-liquidity DEX, bridge stall/partial fill, poisoned/conflicting evidence, mid-flight revocation, deadline compression, gas spike > cap, contradictory/over-constrained objectives, fake txHash rejection, slippage attack, multi-obligation shock + bounded recovery loops.
  - `09.05`: `>= 20` unseen objectives across all categories in frozen fixtures (`tests/fixtures/unseen-objectives-0905.mjs`); verify ambiguity/contradiction detection + live NL extraction when `ANTHROPIC_API_KEY` is configured (or fail closed cleanly & report blocked when unset).
- **Section 9 (`09.06` & `09.07` — Benchmarks & Standard LLM Comparison)**:
  - `09.06`: `>= 12` adversarial multi-step scenarios comparing Baseline Rule-Based Bot vs Ablation 1 (No Twin) vs Ablation 2 (No EVSI) vs Ablation 3 (No Challenger/Proof) vs AXIOM Full across all 6 metrics (Goal Satisfaction %, Net Value Preserved USD, Deadline Compliance %, Unnecessary Capital Spend / Avoided Premature Liquidation USD, Information Acquisition ROI, Recovery Rate on Disrupted Scenarios %) + runtime + paired statistical tests (sign/Wilcoxon/permutation p-values & bootstrap 95% CI). Persist reproducible script + JSON results.
  - `09.07`: Compare AXIOM Full (`Config A`) vs Standard Single-Pass ReAct LLM Baseline (`Config B`) with identical tools, constraints, and real LLM calls. Must NOT fabricate Config B numbers or simulate an LLM with deterministic rules if `ANTHROPIC_API_KEY` is absent; test tool/boundary harness cleanly and mark live Config B blocked if unset.
- **Section 10 (`09.08` — Actual On-Chain Execution Testing)**:
  - Test actual Hedera Testnet transactions through AXIOM's Phase 07 -> Phase 08 execution pipeline using bounded test capital (`<= 1 HBAR`), verify Mirror Node reconciliation & workspace balance/memory updates, verify HCS anchoring (if topic available/creatable) and independently re-verify historical tx `0.0.11746090@1796478490.550733161`. Test Unichain/x402/scheduled autonomy live if configured or fail-closed cleanly if credentials/RPCs are missing.

### 2.3 Section 11–15 Remaining Execution Mandates
- **Section 11**: Original Proposal Compliance & 12-Gap Audit + resolve missing/partial/stubbed gaps.
- **Section 12**: Fix all verified security/math/intelligence/reconciliation bugs, apply hardening DB migrations & update `SCHEMA_VERSION`, run Supabase Security Advisor / catalog audit, re-verify until fixes pass cleanly.
- **Section 13**: Full regression (`npm run lint`, `npm run typecheck`, `npm test`, `npm run test:db` [postgres + auth], `npm run build`, `npm run test:smoke`). State exact pass/fail/skipped counts honestly.
- **Section 14**: Update `README.md` with Phase 09 architecture, benchmark methodology & results, live on-chain tx hashes + HashScan links, compliance findings, and verified limitations.
- **Section 15**: Deliver final report with exact headings (`Original Roadmap Completion`, `Original Proposal Compliance`, `Security Findings`, `Financial Verification`, `Benchmark Results`, `Genuine On-chain Evidence`, `Combined Regression Results`, `Final Readiness`).

---

## 3. Detailed Specialist Subagent Reports

### 3.1 Agent 01 — Module `09.01`: Spending Limits & Authorization
- **File**: [tests/phase-0901.test.mjs](file:///C:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/phase-0901.test.mjs) (`src/` and `db/` untouched)
- **Command**: `node --import ./tests/helpers/register-alias.mjs --test tests/phase-0901.test.mjs`
- **Result**: `25` total | **`8` passed** | **`17` failed** (all 17 are `[DEFECT]` security assertions) | `0` skipped | `22920.50ms`

#### Verified Controls (`8` Passing)
1. **API Auth & CSRF (`1.1`, `1.2`)**: Missing/mismatched `Origin` headers rejected (`403`); unauthenticated sessions fail closed (`401`/`503`); `/api/agent/process` enforces `>= 32` char `CRON_SECRET` via `timingSafeEqual` (`401` on invalid/short/missing).
2. **IDOR, RBAC & Removed Members (`1.3`)**: `viewer`, `operator`, `approver`, `outsider`, and removed `workspace_members` rows blocked from unauthorized writes/reads.
3. **Standard Cap Validation & Intra-Plan Splitting (`2.1`, `3.1`)**: Negative/`0`/`NaN`/`Infinity` policy caps, `createObjective` cap overrides, and single-plan split ops exceeding `maxCapitalExpenditureUsdc`/`maxDailySpendUsdc` rejected.
4. **Precheck & Emergency Stop (`4.1`)**: Revoked/expired auths blocked at `verifyPreSubmissionSafety`/`stepPlan`; `executionPaused` blocks new objectives, agent runs, `controlPlan`, and `stepPlan`; `assertMainnetExecutionDisabled` throws `forbidden`.
5. **Single-Resource Serialization (`5.1`)**: Concurrent `reserveCapital`, same-plan `authorizePlan`, and `recordExecutionOperation` idempotency amount conflicts serialize safely (`409`).
6. **PostgreSQL RLS & Append-Only Triggers (`6.1`)**: Under simulated `axiom_app` role, cross-tenant queries, direct `workspaces.owner_id`/`workspace_members`/`financial_policies` mutations, append-only mutations on `audit_records`/`authorizations`/`execution_submission_attempts`, privilege escalation, and missing `search_path = ""` checks on `axiom_private` `SECURITY DEFINER` functions all fail closed.

#### Confirmed Vulnerabilities (`17` `[DEFECT]` Cases Grouped by Root Cause)
1. **`[HIGH] [DEFECT] 6.2` — Background Execution Sweep Blinded by RLS Under `axiom_app`**:
   - **Location**: `src/lib/server/execution-lifecycle.ts:2201-2238` (`sweepActiveExecutionPlans`)
   - **Repro**: Runs raw `db.query("select ... from execution_plans ...")` without a `transaction(db, null, ...)` or `SECURITY DEFINER` function. Under `axiom_app` (`src/lib/server/db.ts:51`), RLS on `execution_plans` sees `axiom_private.current_user_id() -> null` and returns `plansScanned: 0` against active plans.
2. **`[HIGH] [DEFECT] 5.3` — Concurrent `x402` Payments Bypass `objectives.max_intelligence_budget_usdc`**:
   - **Location**: `src/lib/server/x402.ts:1805-1822, 1942-1950` (`executeApprovedX402Payment`)
   - **Repro**: `computeSpentIntelligenceUsdc` omits `'verifying'`; Step 1 commits `'verifying'`; Step 3 re-checks `workspaceSpent` only and omits `objectiveSpent`. Two concurrent `1.5 USDC` requests under a `2 USDC` objective cap (and `10 USDC` workspace cap) both settled (`3 USDC > 2 USDC`).
3. **`[HIGH] [DEFECT] 5.2, 3.4, 3.5` — 24h Daily Spend Limit Race (TOCTOU), Cross-Channel Blind Spot & Erasure**:
   - **Location**: `src/lib/server/execution-safety.ts:1035-1047, 1275`; `src/lib/server/execution-lifecycle.ts:1433-1439`; `src/lib/server/store.ts:975, 1010-1013`
   - **Repro**: (`5.2`) `authorizeExecutionPlan` sums `authorizations` (step 17) and inserts (step 26) *before* acquiring `workspaces FOR UPDATE` in `appendAuditInTx` (step 29), letting concurrent plans bypass `maxDailySpendUsdc`. (`3.4`) `dailyUsed` ignores settled `x402_payments` (`60 USDC`) and `cross_chain_transfers`, permitting `120 > 100 USDC`. (`3.5`) Calling `stepExecutionLifecycle` from `'authorized'` sets `execution_plans.status = 'executing'` while leaving `objectives.status = 'awaiting_authorization'`, so `updateObjective` can still revoke existing `authorizations` (`revoked_at = now()`) and erase spent amounts from `dailyUsed`.
4. **`[HIGH] [DEFECT] 3.2, 3.3` — Non-Cumulative Objective CapEx & Non-Stablecoin Zero Valuation**:
   - **Location**: `src/lib/server/execution-safety.ts:344-401, 1001-1033`
   - **Repro**: (`3.2`) Plan 1 (`80 USDC`) + Plan 2 (`80 USDC`) under one `100 USDC` objective (`500` daily) both authorize (`160 > 100`). (`3.3`) `HBAR -> HBAR` op without `expectedEffects.amountUsdc` yields `opUsdc = null` and falls through to `{ totalUsdc: maxTotalFeesUsdc }`, pricing `10,000 HBAR` capital as `0.10 USDC` fee against a `10 USDC` cap.
5. **`[HIGH] [DEFECT] 2.3, 2.4, 2.2` — Policy & Objective Validation Bypasses in `importLocalWorkspace`, Status-Only `updateObjective`, and Float Truncation**:
   - **Location**: `src/lib/server/store.ts:149, 505-520, 566, 954-973, 1249-1275`
   - **Repro**: (`2.3`) `importLocalWorkspace` inserts policies with `strict=false` (accepting `maxPerOperationUsdc: 0`, `allowedExecutionNetworks: []`, `allowedOperations: []`) and inserts `'created'` objectives skipping `validateObjectiveAgainstPolicy` (bypassing `executionPaused: true`, `requireHumanApproval: true`, and capex limits). (`2.4`) `updateObjective(..., { status: 'created' })` promotes `draft -> created` without policy revalidation (`executionPaused` and lowered capex bypassed). (`2.2` Medium) `0.0000001` passes `> 0` JS check then `.toFixed(6)` truncates to `"0"` base units.
6. **`[HIGH] [DEFECT] 6.3` — Plaintext `CRON_SECRET` Bearer Header Stored in `pg_net` Request Queue**:
   - **Location**: `db/migrations/0007_memory_monitoring.sql:167-172` (`axiom_private.dispatch_sweep()`)
   - **Repro**: Verified via `pg_get_functiondef('axiom_private.dispatch_sweep'::regproc)`: stores `'Authorization', 'Bearer ' || secret` directly in `net.http_post(...)`.
7. **`[MEDIUM] [DEFECT] 1.4, 4.2, 4.3, 4.4, 5.4, 6.4` — Lifecycle, Role Separation, Attempt Number & Tenant-Count Leaks**:
   - **`4.2` Self-approval**: `execution-safety.ts:1709` / `execution-lifecycle.ts:299` / `execution.ts:299` permit same `owner` to both authorize and execute even when other workspace approvers/operators exist.
   - **`4.3` Pre-flight missing on start/claim**: `execution-lifecycle.ts:451-475` (`controlExecutionPlan('start')`) and `execution-coordinator.ts:1280` advance `execution_plans` to `'executing'` with revoked/expired auth (later blocked at submission).
   - **`4.4` Agent mode bypass (`validateOperationSigningAuthority`)**: `execution-lifecycle.ts:904-909` reads `scopePayload.mode` instead of `scopePayload.binding.mode`, misclassifying `'agent'` mode as `'wallet'` (`execution_submission_attempts.mode = 'wallet'`) and bypassing `allowAgentExecution === false` & mainnet-agent checks (`lines 971-995`).
   - **`5.4` Post-precheck submission drop**: `execution-lifecycle.ts:402-421, 1818-1828` records `attempt_number = 1` (`precheck_rejected`) while `submission_count = 0`; after `retry_safe`, real broadcast reuses `attemptNumber = 1` and silently hits `ON CONFLICT (operation_id, attempt_number) DO NOTHING`.
   - **`1.4` `listObjectives` missing `requireRole`**: `store.ts:898-913` returns `[]` instead of `403` to non-members.
   - **`6.4` `expire_agent_runs(null)` cross-workspace count leak**: `db/migrations/0006_agent_runs.sql:119-129` returns global overdue count `n` to `axiom_app` even when `abort_agent_run` no-ops on non-null user sessions.

---

### 3.2 Agent 02 — Module `09.02`: Provider Revocation & Evidence Security
- **File**: [tests/phase-0902.test.mjs](file:///C:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/phase-0902.test.mjs) (`src/` and `db/` untouched)
- **Command**: `node --import ./tests/helpers/register-alias.mjs --test tests/phase-0902.test.mjs`
- **Result**: `20` total | **`8` passed** | **`12` failed** (`[DEFECT]`) | `0` skipped | `22335.2ms` (all deterministic offline PGlite + local HTTP/ENS mocks; zero live LLM/wallet calls needed)

#### Verified Controls (`8` Passing)
- **`1a` Revocation enforcement**: Cancels pending/authorized x402 challenges, halts mid-flight `/verify -> /settle` (`settleCalls = 0`), blocks new probes & signed evidence ingestion, invalidates dependent strategies, blocks proof & execution safety.
- **`1b` Re-enable governance**: Requires `APPROVERS`, rejects `viewer`/`intruder`/`operator`, requires ENS resolution.
- **`2a`, `2b` Sanitization & Conflicts**: Strips XSS/event/proto-pollution/SQLi/cmd/markdown/`>128 KiB` payloads (marked `unverified`); conflicting verified claims mark both conflicting (`validEvidenceIds = []`).
- **`3a` ENS ECDSA & Draft Standards**: Rejects forged signatures, wrong signer, tampered fields; accurately distinguishes Draft ENSIP-25/26/31 vs Finalized ENSIP-1/5/10/15 (`ENS_STANDARDS_NOTE`).
- **`4a` Core SSRF**: `contracts.assertExternalHttpsUrl` and `x402.safeExternalFetch` block HTTP, credentials, loopback, metadata IPs, `::1`, decimal/hex/octal IPs, and HTTP `301/302/307/308` redirects across `/probe`, `/supported`, `/verify`, `/settle`.
- **`5a`, `5c` Settlement Ordering & API Boundaries**: Enforces verify-before-settle, single-settlement idempotency, workspace cap, API origin/auth, and RLS isolation.

#### Confirmed Vulnerabilities (`12` `[DEFECT]` Cases)
1. **`[CRITICAL] 3b` — `verifyRecordAuthenticity` Skips ECDSA Check When `schema_version` or `expires_at` Is `NULL`**:
   - `File:Line`: `src/lib/server/world-evidence.ts:427-436` — `!hasFullEnvelope` short-circuits to `{ valid: true }` on a forged `0x11...11` signature.
2. **`[CRITICAL] 5b` — Concurrent Step-3 x402 Settlement Race Bypasses Objective Intelligence Cap**:
   - `File:Line`: `src/lib/server/x402.ts:1912-1950` — `preSettle` advisory lock checks `policy.maxIntelligenceBudgetUsdc` only, omitting `objectives.max_intelligence_budget_usdc` (`2 x 350k = 700k > 500k` objective cap succeeded).
3. **`[HIGH] 1c` — Immediate Revocation Does Not Invalidate 15s World-Model Cache**:
   - `File:Line`: `src/lib/server/world-model.ts:65-66,315-321`; `world-state.ts:653-730`; `ens.ts:1044-1175` — `buildUnifiedFinancialWorldModel(..., { useCache: true })` returns stale `validEvidenceIds` within 15s TTL; `clearWorldModelCache` is uncalled and `revisionHash` omits provider/evidence timestamps.
4. **`[HIGH] 1d` — `memory.moduleMemory` Classifies Revoked Provider Evidence as `'verified'`**:
   - `File:Line`: `src/lib/server/memory.ts:56-60` — `MEMORY_SQL` reads `evidence_records` without joining `evidence_providers` (`p.revoked_at is null`, `p.authorization_status = 'authorized'`) or checking `expires_at > now()`.
5. **`[HIGH] 1e` — `operator` Can Escalate `maxPriceUsdc` & `authorizationScope` on Authorized Provider**:
   - `File:Line`: `src/lib/server/ens.ts:1065-1066` (plus upsert `585,683-697`) — calling `setProviderAuthorization(..., { maxPriceUsdc: "999999999", authorizationScope: ... })` without `status: "authorized"` uses `GOVERNANCE_ROLES` instead of `APPROVERS`.
6. **`[HIGH] 3c` — Forward-Only ENS Mismatch Allowed Into `"authorized"` Status**:
   - `File:Line`: `src/lib/server/ens.ts:375,1122-1128` — `spoof-forward-only.eth` pointing forward to victim address with mismatched reverse ENS (`reverseMatch: false`) achieves `ensStatus = "resolved"` and authorizes.
7. **`[HIGH] 4b` — `assertExternalHttpsUrl` Permits `sub.localhost`, `localhost.`, `metadata.google.internal.`**:
   - `File:Line`: `src/lib/server/contracts.ts:77-86` — lacks trailing-dot normalization and `.endsWith(".localhost")`.
8. **`[HIGH] 4c` — `isPrivateOrReservedIp` Misses Hex IPv4-Mapped IPv6 (`::ffff:7f00:1`) and Full `fe80::/10` (`fe90::1`)**:
   - `File:Line`: `src/lib/server/contracts.ts:50-61` — Node's `URL` canonicalizes `::ffff:127.0.0.1` to `::ffff:7f00:1`, bypassing regex check.
9. **`[HIGH] 4d` — Unvalidated `rpcUrl` & `302` Redirect SSRF in `ens.resolveProviderEns` (and `agent-identity.ts` / `uniswap.ts`)**:
   - `File:Line`: `src/lib/server/ens.ts:134-141` (`agent-identity.ts:427-429`, `uniswap.ts:634-635`) — `resolveProviderEns` accepts arbitrary `rpcUrl` and `viem`'s `http()` follows HTTP `302` redirects without `assertExternalHttpsUrl` + `redirect: "manual"`.
10. **`[MEDIUM] 2c` — Single-Pass Sanitizer Bypass (`<scr<svg></svg>ipt>` & `data:image/svg+xml`)**:
    - `File:Line`: `src/lib/server/x402.ts:383-386` — Reconstructs `<script>` after `<svg>` removal; `DANGEROUS_URI_RE` misses `data:image/svg+xml`.
11. **`[MEDIUM] 2d` — Invalid JSON (`NaN`/`Infinity`) Stored with `verification_status = 'valid'`**:
    - `File:Line`: `src/lib/server/x402.ts:500-509,1202` — `JSON.parse` failure falls into catch leaving `flags = []`, persisting `'valid'`.
12. **`[MEDIUM] 2e` — Unsanitized `PAYMENT-REQUIRED` / `PAYMENT-RESPONSE` Metadata Fields**:
    - `File:Line`: `src/lib/server/x402.ts:288,310-335,352-379` — Preserves raw `<script>`/prompt-injection strings in `description`, `resource`, `extra`, `errorReason`.

---

### 3.3 Agent 03 — Module `09.03`: Quantitative Math & Financial Verification
- **File**: [tests/phase-0903.test.mjs](file:///C:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/phase-0903.test.mjs) (`src/` and `db/` untouched)
- **Command**: `node --import ./tests/helpers/register-alias.mjs --test tests/phase-0903.test.mjs`
- **Result**: `17` total | **`12` passed** | **`5` failed** (all 4 leaf failures + parent `5.1` are genuine `[DEFECT]`s; all test-harness policy/SQL errors eliminated) | `0` skipped

#### Verified Quantitative Computations (`12` Passing)
- **`1.1`–`1.3`**: Exact 256-bit & `MAX_SAFE_INTEGER` BigInt math, nullable propagation, `6 <-> 8 <-> 18` decimal rescaling, `ceil` inputs/fees, `floor` min outputs, rejection of `<=0`/`NaN`/`Infinity`/fractional values, cross-asset non-additivity.
- **`2.1`, `2.2`**: Mandatory Treasury scenario (`20+30+50 = 100` settled; 1% external shortfall `49.50` -> `500_000`; external `50 USDC` ETA after `10m` deadline excluded).
- **`3.1`, `3.2`**: Exact rational EVSI verification for Option A (`$20`/`$600`), Option B (`$100`/`$100`), `P(adverse)=0.2`, `TPR=0.9`, `TNR=0.9` (`EVSI = $47.60` net decision-flip check) + zero-value, perfect, misleading/flipped, missing priors, diminishing marginal EVSI, delay cost, and overlap clusters.
- **`4.1`–`4.3`, `5.1b`, `5.2`**: Analytical Wilson 95% intervals (`0/0`, `0/15`, `3/20`, `20/20`), linear quantiles, `<10` vs `>=10` `minRequiredSamples` fallback, Brier score chronological `75%/25%` split on shuffled DB rows, minimax regret separation, planner `no_action` on Obl 1 (`$20k` covered by `$25k` without premature liquidation), and CPM latest safe initiation bounds.

#### Confirmed Production Defects (`4` Leaf `[DEFECT]` Cases)
1. **`[HIGH] [DEFECT 1.4]` — Intermediate Cross-Chain `uniswap-swap` `settlement_outcome` Double-Counted in `finalizedSettlement`**:
   - `File:Line`: `src/lib/server/intelligence-recovery.ts:759-771` & `src/lib/server/execution-reconcile.ts:2909-2926`
   - `Repro`: `recon.finalizedSettlement` returned `"60000000"` (`30M Unichain + 30M Hedera`) instead of `"30000000"` because `buildReconstructionFromContext` sums ALL `settlement_outcome` rows via `convertToSettlementOrUsdcUnits` without checking `network === settlementAsset.network`, `assetId === settlementAsset.assetId`, non-intermediate `operationKind`, or `recipient`.
2. **`[CRITICAL] [DEFECT 2.3]` — Post-Deadline External Arrival (`T0+12m > T0+10m`) Marks Expired Settlement Objective Complete**:
   - `File:Line`: `src/lib/server/execution-reconcile.ts:2534-2675` (`evaluateObjectiveSettlementInTx`)
   - `Repro`: Expected `currentConfirmedBalance = "50000000"`, `remainingShortfall = "50000000"`, `completed = false` when external `50 USDC` settles at `T0+12m` after `T0+10m` deadline. Actual: `"100000000"`, `completed = true` because `objRow.deadline` is never checked.
3. **`[HIGH] [DEFECT 4.4]` — Verified High-Gas Reverted & Delayed Tail Outcomes Quarantined / Stripped from `failure_rate`**:
   - `File:Line`: `src/lib/server/world-adaptive.ts:411-414`, `1155-1158`, `1298-1355`
   - `Repro`: `confirmedOps` filters only `status === "confirmed"`, marking verified on-chain `failed` executions (with real `transaction_id`) as `unreconciled_execution`; MAD outlier checks add extreme verified `network_fee`/`settlement_seconds` rows into shared `newlyQuarantinedMadIds` and skip them across metrics including `failure_rate` (survivorship bias).
4. **`[HIGH] [DEFECT 5.1a]` — `analyzeDynamicLiquidityHorizon` Fails to Subtract `$25k` `currentlyAvailable`**:
   - `File:Line`: `src/lib/server/intelligence-twin.ts:604-607` (`buildUpdatedTimeline`)
   - `Repro`: `$25k` available vs `$20k@30m + $35k@4h + $45k@24h` (`targetBalance = null`, `snapshot.temporal.currentShortfall = "0"`). Entered `else if (snapshot.temporal.currentShortfall !== null)` -> `exactAdd("0", "100000000000") = "100000000000"` instead of `"75000000000"` (`$100k - $25k`). Also double-counts `overdueTotal` whenever `currentShortfall > 0`.

---

### 3.4 Agent 04 — Modules `09.04` & `09.05`: Adversarial Scenarios & Unseen Objectives
- **Files**: [tests/fixtures/unseen-objectives-0905.mjs](file:///C:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/fixtures/unseen-objectives-0905.mjs) (22 frozen scenarios), [tests/phase-0904.test.mjs](file:///C:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/phase-0904.test.mjs) (`src/` and `db/` untouched)
- **Command**: `node --import ./tests/helpers/register-alias.mjs --test tests/phase-0904.test.mjs`
- **Result**: `34` total | **`22` passed** | **`12` failed** (`09.04(b)` + `11/22` unseen scenarios) | `0` skipped | `27232.99ms`

#### Module `09.04` Adversarial Outcomes (`9/10` Pass, `1` Fail)
- **PASS**: `09.04(a)` 60% liquidity shock / zero-liquidity DEX; `09.04(c)` poisoned/conflicting evidence; `09.04(d)` mid-flight revocation; `09.04(e)` deadline compression/expired quote; `09.04(f)` gas spike > cap & recovery exhaustion; `09.04(g)` contradictory/over-constrained objectives; `09.04(h)` fake tx hashes/wrong recipient/unfinalized EVM; `09.04(i)` slippage manipulation; `09.04(j)` multi-obligation horizon, `executionPaused`, `MAX_RECOVERY_REVISIONS`.
- **FAIL (`09.04(b)`)**: Stalled bridge leg + partial fill (`20M` baseline + `30M` leg-1 settled, `50M` bridge stalled) — `evaluateObjectiveSettlementStatus` gave `remainingShortfall = "50000000"`, but `handleExecutionRecoveryTrigger` returned `"70000000"`.

#### Module `09.05` Unseen Objectives & Live NL Gate (`13/24` Pass, `11/22` Unseen Fail)
- **`09.05-Integrity` (`PASS`)**: Verified 22 frozen unseen scenarios + deterministic SHA-256 fixture digest.
- **`09.05-NL-Live` (`PASS`)**: **Live LLM evaluation BLOCKED (`ANTHROPIC_API_KEY` unset)**. Verified `llm.verifyAvailableModel()`, `interpretObjectiveWithLlm()`, `challengeStrategyWithLlm()`, malformed model fallback, and `evaluateObjectiveIntelligence({ useLlm: true })` fail closed cleanly (`interpretationMode: "deterministic"`, `modelId: null`, zero fabricated confidence).
- **PASS (`11/22` Unseen)**: `unseen-07`, `08`, `09`, `10`, `11`, `12`, `14`, `17`, `19`, `20`, `22` (all infeasible, insufficient-data, low-liquidity deferral, ambiguity, and contradictory cases correctly abstained/blocked).
- **FAIL (`11/22` Unseen — all downstream of confirmed `src/` defects)**: `unseen-01`, `02`, `03`, `04`, `05` (`no_action` blocked!), `06`, `13`, `15`, `16`, `18` (EVSI `skip_no_decision_impact`), `21`.

#### Confirmed Root-Cause Defects (`5` Issues)
1. **`[HIGH]` Twin Latency Compounding (`+600s`/node -> `+1800s`) & `25%` `partial_capital_availability` Haircut Self-Block Feasible Strategies (Even `no_action`)**:
   - `File:Line`: `src/lib/server/intelligence-twin.ts:1262-1276`, `1300-1310`, `1345-1350`, `1807`; `src/lib/server/intelligence-proof.ts:696-704`, `741-758`, `1628-1682`
   - `Repro`: Adds `+600s` per sequential node (even read-only/reconcile nodes -> `1856s`/`2471s`) breaking `deadline_feasible`, and `partial_capital_availability` cuts `7500` bps (`-25%`) off settled output (`robustFeasible = false`), blocking exact-quote strategies AND even blocking `unseen-05` (`no_action`) via `Simulation projects worst-case settlement shortfall of 9000000 base units`.
2. **`[HIGH]` Recovery Shortfall Drops Pre-Execution Confirmed Baseline**:
   - `File:Line`: `src/lib/server/execution-recovery.ts:818-824` (vs `execution-reconcile.ts:2661-2662`) — computes `maxUnits(baselineWorldSettled, explicitConfirmed)` instead of summing pre-execution settled baseline + post-snapshot execution deliveries (`30M` vs `50M`, leaving `"70000000"` shortfall vs `"50000000"`).
3. **`[HIGH]` `"uniswap-swap"` Operation Check Mismatches `AllowedFinancialOperation` Policy Union**:
   - `File:Line`: `src/lib/server/intelligence-planner.ts:504-506` vs `src/types/onboarding.ts:82-89` (`intelligence-proof.ts:125-131`) — blocks all cross-chain strategies unless untyped `"uniswap-swap"` string is in `allowedOperations`, also starving `unseen-18` EVSI flip (`skip_no_decision_impact`).
4. **`[HIGH]` Multi-Chunk Split Emits Duplicate Allocations, Chains `dependsOn` Dropping Earlier Delivery Chunks & Exceeds Per-Op Cap on `reconcile`**:
   - `File:Line`: `src/lib/server/intelligence-planner.ts:2203, 2514-2519, 2536, 2553`; `src/lib/server/intelligence-proof.ts:781-789, 1171-1174, 1326-1334, 1480-1486` (`unseen-04`, `unseen-15`).
5. **`[MEDIUM]` Competing Within-Horizon Obligations & Cross-Asset `min_treasury_reserve` Subtraction Bug**:
   - `File:Line`: `src/lib/server/intelligence-planner.ts:346-348`; `src/lib/server/intelligence-proof.ts:369-400, 1362-1390` (`unseen-09` and HBAR-funded routes).

---

### 3.5 Agent 05 — Modules `09.06` & `09.07`: Conventional Bot & Standard LLM Benchmarks
- **Files**: [tests/fixtures/benchmark-0906.mjs](file:///C:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/fixtures/benchmark-0906.mjs), [tests/fixtures/benchmark-results-0906.json](file:///C:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/fixtures/benchmark-results-0906.json), [tests/phase-0906.test.mjs](file:///C:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/phase-0906.test.mjs) (`src/` and `db/` untouched)
- **Command**: `node --import ./tests/helpers/register-alias.mjs --test tests/phase-0906.test.mjs`
- **Result**: `6` total | **`6` passed** | `0` failed | `0` skipped | `15604.61ms`

#### Observed Module `09.06` Pre-Fix Multi-Step Benchmark Results (`15` Scenarios: `14` Recoverable + `1` Unrecoverable `bench-15`, `4` Disrupted — Preserved Baseline)

> **Preservation Note**: These pre-fix 15-scenario numbers (from `benchmark-results-0906.json` v1, also recorded in [docs/phase-09-checkpoint.md](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/docs/phase-09-checkpoint.md#L107-L114)) are permanently preserved here as the pre-remediation baseline and are **never overwritten** by post-fix expanded benchmark runs.

| Configuration | Goal Sat. Rate (`%`) | Overall Sat. (`%`) | Net Value Preserved (`USD`) | Median (`IQR`) `USD` | Deadline Comp. (`%`) | Unnec. Capital Spend (`USD`) | Avoided Premature Liq. (`USD`) | Info Acq. ROI | Recovery Rate (`%`) | Mean Runtime (`ms`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Baseline (Conventional Rule-Based Bot)** | `35.71%` | `33.33%` | `-$4,196.80` | `-$17.25` (`$1,291.75`) | `33.33%` | `$15,400.00` | `$0.00` | `null` (`$0` ev) | `0.00%` | `0.261` |
| **AXIOM Ablation 1 (No Digital Twin)** | `42.86%` | `40.00%` | `$12,838.35` | `-$1.00` (`$2,341.95`) | `46.67%` | `$7,100.00` | `$8,300.00` | `-1.0` (`$3.50` ev) | `100.00%` | `6.729` |
| **AXIOM Ablation 2 (No EVSI)** | `42.86%` | `40.00%` | `$12,802.85` | `-$2.00` (`$2,341.95`) | `46.67%` | `$7,100.00` | `$8,300.00` | `-1.0` (`$39.00` ev) | `100.00%` | `6.007` |
| **AXIOM Ablation 3 (No Challenger/Proof)** | `42.86%` | `40.00%` | `$12,838.35` | `-$1.00` (`$2,341.95`) | `46.67%` | `$7,100.00` | `$8,300.00` | `-1.0` (`$3.50` ev) | `100.00%` | `7.757` |
| **AXIOM Full (4.0 Core Engine)** | `42.86%` | `40.00%` | `$12,838.35` | `-$1.00` (`$2,341.95`) | `46.67%` | `$7,100.00` | `$8,300.00` | `-1.0` (`$3.50` ev) | `100.00%` | `7.353` |

- **Observed Paired Statistical Comparisons (`N = 15`, bootstrap `4000`, `seed = 20260906`)**:
  - `axiom_full` vs `baseline_rule_bot`: `W/T/L = 6/5/4`, mean delta `+$1,135.676667`, median delta `$0` (`IQR $3,251.90`), exact sign `p = 0.75390625`, exact Wilcoxon `p = 0.23242188`, exact paired permutation `p = 0.16796875`, 95% CI `[-$259.459833, +$2,604.701917]`.
  - `axiom_full` vs `axiom_no_evsi`: `W/T/L = 3/12/0`, mean delta `+$2.366667`, exact sign `p = 0.25`, Wilcoxon `p = 0.25`, permutation `p = 0.25`, 95% CI `[$0, +$6.266667]` (saves `$35.50` redundant probe spend).
  - `axiom_full` vs `axiom_no_twin` and vs `axiom_no_challenger`: `W/T/L = 0/15/0`, mean delta `$0`, `p = 1` — **honestly reported without synthetic overrides**, because real upstream `qualifyCapabilities`/`searchCandidateStrategies` + synthetic 25% `partial_capital_availability` haircut + missing `asset_snapshots.detail` (`tokenAssociated: null`) + `1180s` conservative bridge timing blocked `bench-04..11` upstream before Twin/Challenger divergence (confirmed via `runPhase07Demonstrations()` `robustPreferredStrategyId: null` and `finding1RawTwinAllFalse: true`).

#### Module `09.07` Standard Single-Pass ReAct LLM Comparison Status
- **Live Config B Status**: **`BLOCKED: ANTHROPIC_API_KEY not configured`** (`liveExecuted: false`, `mode: "blocked_missing_credential"`, `metrics: null`, `scenarioResults: []`; zero fabricated LLM completions).
- **`[MOCK HARNESS VERIFICATION - NOT LIVE CONFIG B]`** (verified in `phase-0906.test.mjs`): `REACT_HARNESS_TOOLS` defines 7 identical JSON-schema tools (`inspect_world_state`, `query_liquidity_routes`, `evaluate_risk_horizon`, `request_evidence_probe`, `submit_execution_step`, `inspect_recovery_state`, `finalize_decision`); valid multi-turn execution passes while schema errors, per-op breaches, intelligence budget overruns, fabricated settled balances, and fabricated txHashes fail closed (`FAIL_CLOSED_SCHEMA_VIOLATION`, `FAIL_CLOSED_POLICY_VIOLATION`, `FAIL_CLOSED_FABRICATION_DETECTED`).

---

### 3.6 Agent 06 — Module `09.08`: Actual On-Chain Execution Testing
- **File**: [tests/phase-0908.test.mjs](file:///C:/Users/UJJWAL%20KUMAR/Desktop/Axiom/tests/phase-0908.test.mjs) (`src/` and `db/` untouched)
- **Offline Command (`4/4` pass, exit `0`)**: Tests live gating (`executionPaused`, missing/expired auth, network mismatch, budget breach, `execution-engine.ts:275-290` agent no-hook block), historical tx schema & math (`spent = 100000000`, negative recipient/router/revert rejection), fail-closed missing credentials/RPCs, and financial memory + premature `'completed'` regression (`Test D`).

#### Genuine On-Chain Verification Evidence (Hedera Testnet — Zero Keys Exposed)

##### A. Pre-Fix Discovery Run (Agent 06, Explicit `submitHook`, `0.65226692 HBAR <= 1.00 HBAR`)
1. **Historical Transaction Independent Mirror Node Verification**:
   - **Tx ID**: `0.0.11746090@1796478490.550733161` (`0.0.11746090-1796478490-550733161`)
   - **HashScan**: https://hashscan.io/testnet/transaction/0.0.11746090-1796478490-550733161
   - **Result**: `SUCCESS` (`CONTRACTCALL`, router `0.0.19264`, `gas_used: 143855`, `consensus_timestamp: 1796478502.523153104`, spent `100,000,000` tinybars / `1.0 HBAR`, fee `27,907,870` tinybars, received `2,946` USDC base units `0.0.429274`).
   - `verifyHistoricalHederaSwapEvidence`: `verified: true`, `stageStatus: "settlement_verified"`, all 6 checks passed.
2. **Controlled Live Phase 07 -> Phase 08 Swap (`HEDERA_OPERATOR_ID = 0.0.11746090`)**:
   - **Protocol Detail**: SaucerSwap V2 is Mainnet-only (`src/lib/networks.ts:180-184`, `world-liquidity.ts:74`); Testnet executes via SaucerSwap V1 (`router: 0.0.19264`, `whbar: 0.0.15058`, WHBAR/USDC pool `0xf25a66c45c9bc839127ef51fb157180afccde45f`).
   - **Balances Before**: HBAR `757,793,815` tinybars (`7.57793815 HBAR`), USDC `2,946`, WHBAR/SAUCE `not_associated`.
   - **Live Swap Tx ID**: `0.0.11746090@1796531242.531230891` (`0.0.11746090-1796531242-531230891`)
   - **HashScan**: https://hashscan.io/testnet/transaction/0.0.11746090-1796531242-531230891
   - **Mirror Result**: `SUCCESS`, `entity_id: "0.0.19264"`, `consensus_timestamp: "1796531246.710770487"`, `gas_used: "143855"`, fee `24,455,350` tinybars, `actualInputAmount: "20000000"` (`0.20 HBAR`), `actualOutputAmount: "9831"` (`0.009831 USDC` at `0.0.429274`). `reconcileOperationOutcome`: `verified: true`, `stageStatus: "settlement_verified"`.
   - **Balances After Swap**: HBAR `713,338,465` tinybars (`-44,455,350` tinybars), USDC `12,777` (`+9,831`).
3. **Live HCS Topic Creation, Audit Anchoring & Mirror Proof**:
   - Fail-closed verified when `HCS_TOPIC_ID` unset (`StoreError("unavailable")`).
   - **Live `createHcsTopic`**: Topic `0.0.11756615`, Tx `0.0.11746090@1796531325.405135634` (https://hashscan.io/testnet/transaction/0.0.11746090-1796531325-405135634).
   - **Live `anchorAuditRecord`**: Sequence `1`, Tx `0.0.11746090@1796531334.450961952` (https://hashscan.io/testnet/transaction/0.0.11746090-1796531334-450961952), `consensusTimestamp: "1796531339.509978104"`, `messageHash: "c2f99984d88cd6648594fc202f777826e96abfc38104eb889c12b352ba2d2ec2"`.
   - **`verifyAnchorAgainstMirror`**: `verified: true`, `status: "verified"`, `payloadHash === expectedPayloadHash === "7e4483456f9dcb17b8d918fd9397000c95b02ed5d0caebdc52bb6db4bad5fea6"`.
   - **Final Balance After HCS**: HBAR `692,567,123` tinybars (Total live spend across swap + HCS = **`0.65226692 HBAR <= 1.00 HBAR`**).

##### B. Post-Fix Native Autonomous Verification (`LIVE 09.08`, No `submitHook`, `0.45956921 HBAR <= 1.00 HBAR`)
- **Command**: `AXIOM_RUN_LIVE_0908=1 node --import ./tests/helpers/register-alias.mjs --test tests/phase-0908.test.mjs`
- **Result**: **`6` passed, `0` failed, `0` skipped** (`76822.55ms`); executed via native `engine.stepPlan` autonomous agent path **without** any injected `submitHook`, with Phase D finalization (`completeStep.auditRecordId` non-null) and HCS anchoring.
- **Historical Tx Re-Verification**: `0.0.11746090@1796478490.550733161` ([HashScan](https://hashscan.io/testnet/transaction/0.0.11746090-1796478490-550733161)) — `verified: true`, `SUCCESS`, `consensusTimestamp: "1796478502.523153104"`, `entityId: "0.0.19264"`, `chargedTxFee: "27907870"`.
- **Balances Before (`0.0.11746090`)**: HBAR `602,017,735` tinybars (`6.02017735 HBAR`), USDC `32,428` base units, `associatedTokenCount: 1`. (Note: Phase 07 diagnostic check recorded `status: "abstained"`, `executionEligible: false` under `simulation_robust_feasible` before the bounded native Phase 08 execution.)
- **Native Autonomous Swap Tx ID**: `0.0.11746090@1796543898.086434269` ([HashScan](https://hashscan.io/testnet/transaction/0.0.11746090-1796543898-086434269))
  - `receiptStatus: "submitted"`, `mirrorResult: "SUCCESS"`, `consensusTimestamp: "1796543905.186955104"`.
  - `actualInputTinybars: "20000000"` (`0.20 HBAR`), `actualOutputUsdc: "9823"` (`0.009823 USDC`), `chargedTxFeeTinybars: "25174625"`.
  - `planStatus: "completed"`, `objectiveCompleted: true`; `balancesAfterSwap`: HBAR `556,843,110` tinybars, USDC `42,251` (`+9,823`), `dbObservedUsdcAfter: "42251"`.
- **Live HCS Audit Anchor (Reused Topic `0.0.11756615`)**:
  - `failClosedWithoutTopic: true` (`HCS_TOPIC_ID` unset check passed), `reusedTopic: true`.
  - **Anchor Tx ID**: `0.0.11746090@1796543908.569917095` ([HashScan](https://hashscan.io/testnet/transaction/0.0.11746090-1796543908-569917095)), `sequenceNumber: "2"`, `consensusTimestamp: "1796543916.050230104"`, `mirrorVerified: true`, `mirrorStatus: "verified"`.
- **Final Balance & Total Spend**: HBAR `556,060,814` tinybars; total live HBAR spent across swap + fee + HCS anchor = **`45,956,921` tinybars (`0.45956921 HBAR <= 1.00 HBAR`)**.

#### Confirmed Phase 07/08 Live Pipeline Defects Flagged by Agent 06
1. `src/lib/server/intelligence-proof.ts:1362-1389` (`min_treasury_reserve`): Subtracts non-USDC target capital from stablecoin-only `totalTreasuryUsdc`, breaking HBAR-funded swaps.
2. `src/lib/server/intelligence-twin.ts:1247-1257,1306-1343,1807`: `partial_capital_availability` 25% haircut & multi-leg `network_interruption` mark live feasible swaps `robustFeasible = false`.
3. `src/lib/server/execution-engine.ts:275-290`: `buildProductionLifecycleDeps` validates `agentSigner()`, then lacks native `local-swap` SaucerSwap V1 handler and falls through to `"External user wallet signature is required prior to network broadcast."` unless caller supplies `opts.submitHook`.
4. `src/lib/server/execution-reconcile.ts:3034-3056,3559` + `src/lib/server/execution-lifecycle.ts:1195-1207,1922-1931`: `updatePlanSummaryInTx` marks `execution_plans.status = 'completed'` prematurely before Phase D runs, causing Phase D to hit `TERMINAL_PLAN_STATUSES`, skip `final_settlement` audit emission (`auditRecordId: null`), and leave `objectives.status` stuck in `'executing'`.
5. `src/lib/server/execution-reconcile.ts:3475,2908-2995` + `treasury.ts:105-128`: Phase 08 DAG ops have `execution_id = null` (so `capital_allocations` transitions to `'released'` instead of `'finalized'` and observations persist as `model_calibration`), while `asset_snapshots` table lacks `detail jsonb` (`tokenAssociated` stays `null` on DB snapshots).

---

## 4. Section 11 Original Proposal Compliance, Traceability Matrix & 12-Gap Audit

> **Proposal Reference**: Audited directly against [AXIOM_4.0_Project_Proposal.docx](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/AXIOM_4.0_Project_Proposal.docx) (ETHGlobal Agentic Markets — Sections 01–12, 9 intelligence modules, 6 acceptance milestones), actual source code (`src/`, `db/`), and all Phase 09 audit criteria.

### 4.1 Nine Core Intelligence Modules Status

| Intelligence Module | Status | Verified Implementation Evidence |
| :--- | :--- | :--- |
| 1. World State & Financial Accounting | **PARTIALLY IMPLEMENTED** | `world-state.ts`, `world-model-math.ts`, `treasury.ts` enforce BigInt math & non-additivity, but `asset_snapshots` lacks `detail jsonb` (`tokenAssociated` / `allowances` always `null` from DB) and world-model 15s cache ignores provider revocations. |
| 2. Liquidity Discovery & Route Qualification | **PARTIALLY IMPLEMENTED** | `world-liquidity.ts`, `saucerswap.ts`, `uniswap.ts` execute real quotes; `"uniswap-swap"` policy check bug in `intelligence-planner.ts:504` blocks cross-chain routes under typed policies. |
| 3. Dynamic Liquidity Horizon & Temporal Twin | **PARTIALLY IMPLEMENTED** | `world-temporal.ts` handles CPM critical path & ETA exclusion correctly, but `intelligence-twin.ts:604-607` omits `currentlyAvailable` on workspace timelines, `+600s`/node compounding inflates delays, and lacks `fund_immediately` / `staged_funding` / `wait_and_defer` + opportunity cost comparison. |
| 4. Epistemic Evidence & Bayesian EVSI Optimizer | **IMPLEMENTED (WITH SECURITY FIXES NEEDED)** | `world-evidence.ts`, `intelligence-evidence.ts` implement exact rational EVSI, overlap clusters, portfolio optimization, and x402 integration; blocked on live x402 facilitator (`X402_FACILITATOR_URL` unset) and needs cache/revocation/objective-cap fixes. |
| 5. Adversarial Digital Twin & Reverse Stress | **PARTIALLY IMPLEMENTED** | `intelligence-twin.ts` implements all 7 stress scenarios & 5 reverse-stress boundaries, but flat `+600s`/node delay & 25% `partial_capital_availability` haircut self-block valid strategies and `no_action`. |
| 6. Financial Debate, Challenger & Independent Proof | **PARTIALLY IMPLEMENTED** | `intelligence-proof.ts` verifies conservation/bounds independently; contains `min_treasury_reserve` HBAR/USDC mismatch, multi-chunk `dependsOn` shortfall bug, and blocks on Twin false negatives. |
| 7. Execution Coordinator, Authorization & Reconciliation | **PARTIALLY IMPLEMENTED** | `execution-safety.ts`, `execution-lifecycle.ts`, `execution-reconcile.ts` provide lease/fencing/3x reconciliation; has RLS sweep blindspot, `binding.mode` fallback bug, post-deadline completion bug, premature `completed` skipping Phase D `auditRecordId`, missing native `local-swap` agent handler, and cap/TOCTOU gaps. |
| 8. Objective-Level Recovery | **PARTIALLY IMPLEMENTED** | `intelligence-recovery.ts`, `execution-recovery.ts` handle crash-window & re-planning; `intelligence-recovery.ts:759-771` double-counts intermediate Unichain swaps and `execution-recovery.ts:818-824` drops pre-execution confirmed wallet baseline (`70M` vs `50M`). |
| 9. Out-of-Sample Calibration & Regret Attribution | **PARTIALLY IMPLEMENTED** | `world-uncertainty.ts`, `world-adaptive.ts`, `intelligence-regret.ts` compute Wilson/Brier/minimax regret cleanly, but `world-adaptive.ts` quarantines verified on-chain reverts (`unreconciled_execution`) and leaks MAD outlier quarantines into `failure_rate`. |

### 4.2 Detailed Audit of the 12 Enumerated Potential Gaps

| Gap # | Audit Target Description | Status | Observed Evidence & Gap Details |
| :--- | :--- | :--- | :--- |
| **Gap 1** | **Non-LLM baseline vs Full AXIOM neuro-symbolic separation** | **PARTIALLY IMPLEMENTED** | `llm.ts` cleanly separates NL priority/ambiguity extraction (`interpretObjectiveWithLlm`) from authoritative deterministic math, but live NL evaluation & `09.07` `Config B` LLM agent comparison are **BLOCKED** by unset `ANTHROPIC_API_KEY`. |
| **Gap 2** | **Explicit `fund_immediately` vs `staged_funding` vs `wait_and_defer` strategy modes** | **MISSING** | Search (`Select-String`) confirmed **zero** occurrences of `fund_immediately`, `staged_funding`, or `wait_and_defer` in `src/lib/server/`. Only `no_action` and upfront full/partial execution candidates exist. |
| **Gap 3** | **Explicit opportunity cost calculation across waiting / staging vs immediate liquidation** | **MISSING** | Search confirmed **zero** explicit `opportunityCost` calculations in `intelligence-planner.ts` / `intelligence-twin.ts` / `world-temporal.ts` to compare holding volatile assets / deferring future obligations against immediate conversion cost/slippage. |
| **Gap 4** | **Priority-aware obligation scheduling (`obligations.priority`)** | **PARTIALLY IMPLEMENTED** | `0001_core_schema.sql` and `0005_treasury_apis.sql` have no `priority` column on `obligations` (chronological deadline sort only). High/critical obligations tied at or near overlapping windows lack explicit priority weights. |
| **Gap 5** | **Causal dependency impact propagation across multi-step DAG & bridge delays** | **PARTIALLY IMPLEMENTED** | `world-temporal.ts` CPM propagates DAG topological start/finish times cleanly; however, `intelligence-twin.ts:1270` applies un-causal flat `+600s` congestion to read-only/reconcile leaves rather than propagating edge/bridge delays selectively along dependent branches. |
| **Gap 6** | **Persisted `tokenAssociated` & ERC-20 `allowances` metadata on DB `asset_snapshots`** | **MISSING** | `asset_snapshots` has no `detail` column (`db/migrations/*.sql`) and `treasury.ts` only inserts raw balance/valuation, forcing `world-state.ts:101-139` to emit `tokenAssociated: null` and `allowances: {}` in production DB reads. |
| **Gap 7** | **Immediate revocation & stale cache/memory invalidation** | **PARTIALLY IMPLEMENTED** | `ens.ts` DB invalidation clears challenges & strategy flags, but `world-model.ts` 15s cache and `memory.ts` (`MEMORY_SQL`) continue serving revoked provider evidence as `valid`/`verified`. |
| **Gap 8** | **Complete EIP-191/ENSIP verification & reverse ENS binding** | **PARTIALLY IMPLEMENTED** | ENSIP draft/finalized labeling & canonical signing exist, but `world-evidence.ts:427-436` short-circuits `{ valid: true }` on null metadata and `ens.ts:1122-1128` authorizes forward-only ENS spoofing (`reverseMatch: false`). |
| **Gap 9** | **Live Unichain DEX + USDT0 Cross-Chain + Paid x402 Facilitator Settlement** | **BLOCKED BY CREDENTIALS** | Unichain/USDT0/x402 code & offline mocks are implemented, but `.env.local` has `UNICHAIN_RPC_URL`, `UNISWAP_API_KEY`, `X402_FACILITATOR_URL` unset (mainnet also gated fail-closed by `assertMainnetExecutionDisabled`). |
| **Gap 10** | **Autonomous Scheduled Execution Sweep Under `axiom_app` + Secret-Free `pg_net` Dispatch** | **PARTIALLY IMPLEMENTED** | `monitoring.ts` sweep works for agent runs, but `execution-lifecycle.ts:2201-2238` (`sweepActiveExecutionPlans`) fails under `axiom_app` RLS and `0007_memory_monitoring.sql:167-172` stores plaintext `CRON_SECRET` inside `pg_net`. |
| **Gap 11** | **Native Autonomous Agent On-Chain Execution (`local-swap`) & Clean Plan/Audit Finalization** | **PARTIALLY IMPLEMENTED** | Live Hedera Testnet SaucerSwap V1 + HCS verified via explicit `submitHook`, but native `buildProductionLifecycleDeps` lacks `local-swap` execution, premature `completed` skips Phase D `auditRecordId`, and `execution_id = null` drops DAG `finalized` allocation tracking. |
| **Gap 12** | **Verified Tail-Risk & Post-Deadline Accounting Integrity** | **PARTIALLY IMPLEMENTED** | Core math is exact BigInt/rational, but `execution-reconcile.ts:2534-2675` counts post-deadline inflows as completed, `world-adaptive.ts` strips reverted/tail events from `failure_rate`, and `intelligence-twin.ts:604-607` omits `currentlyAvailable` when `targetBalance === null`. |

### 4.3 Requirement-to-Code-to-Test Traceability Matrix

#### A. Original Proposal Features & Milestones ([AXIOM_4.0_Project_Proposal.docx](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/AXIOM_4.0_Project_Proposal.docx))

| Proposal Feature / Milestone | Authoritative Source Paths & Symbols | Verified Test Coverage | Current Status |
|---|---|---|---|
| **Neuro-Symbolic Separation & 5-Page Workspace** (Sec. 04, 10) | `src/lib/server/llm.ts` (`interpretObjectiveWithLlm`, `challengeStrategyWithLlm`), `src/lib/server/intelligence-planner.ts` (`interpretObjectiveDeterministic`), `src/app/app/(shell)/{overview,intelligence,treasury,activity,settings}/page.tsx` | `tests/phase-0701.test.mjs`, `tests/phase-0904.test.mjs` (`09.05-NL-Live`), `tests/smoke-routes.mjs` (21 routes) | **Implemented** (Live LLM blocked: `ANTHROPIC_API_KEY` unset; deterministic fail-closed verified) |
| **Milestone 1: Hedera Core & SaucerSwap V1** (Sec. 06, 11) | `src/lib/server/hedera.ts`, `src/lib/server/saucerswap.ts`, `src/lib/server/execution.ts`, `src/lib/server/execution-engine.ts` (`buildProductionLifecycleDeps`, `stepPlan`) | `tests/phase-0501.test.mjs`, `tests/phase-0807.test.mjs`, `tests/phase-0908.test.mjs` | **Implemented & Live-Verified** (Historical + `LIVE 09.08` native execution without `submitHook`: `6/6` passed) |
| **Milestone 2: Unichain + USDT0 OFT Cross-Chain Path** (Sec. 03, 06, 11) | `src/lib/server/uniswap.ts`, `src/lib/server/cross-chain.ts`, `src/lib/server/execution-cross-chain.ts`, `src/lib/networks.ts` | `tests/phase-0503.test.mjs`, `tests/phase-0504.test.mjs`, `tests/phase-0803.test.mjs`, `tests/phase-0904.test.mjs` | **Implemented Offline / Blocked Live** (`UNICHAIN_RPC_URL`, `UNISWAP_API_KEY` unset; testnet USDT0 unsupported) |
| **Milestone 3: Closed-Loop Intelligence + EVSI** (Sec. 05, 11) | `src/lib/server/intelligence-engine.ts` (`evaluateObjectiveIntelligence`), `src/lib/server/intelligence-evidence.ts` (`computeBayesianEvsi`, `optimizeInformationPortfolio`) | `tests/phase-0704.test.mjs`, `tests/phase-0707.test.mjs`, `tests/phase-0903.test.mjs`, `tests/phase-0904.test.mjs` | **Implemented** |
| **Milestone 4: ENSv2 Trust & x402 Evidence Purchases** (Sec. 06, 11) | `src/lib/server/ens.ts`, `src/lib/server/x402.ts`, `src/lib/server/world-evidence.ts`, `src/lib/server/memory.ts` | `tests/phase-0505.test.mjs`, `tests/phase-0506.test.mjs`, `tests/phase-0902.test.mjs` | **Implemented Offline / Blocked Live** (`ENS_RPC_URL`, `X402_FACILITATOR_URL` unset; Draft ENSIP-25/26/31 labeled) |
| **HCS Decision Anchoring & Agent Identity** (Sec. 06, 11) | `src/lib/server/hcs.ts` (`createHcsTopic`, `anchorAuditRecord`, `verifyAnchorAgainstMirror`), `src/lib/server/agent-identity.ts`, `src/lib/server/execution-reconcile.ts` | `tests/phase-0507.test.mjs`, `tests/phase-0508.test.mjs`, `tests/phase-0908.test.mjs` | **HCS Live-Verified** (topic `0.0.11756615`); Draft EIP-8004 read-only |
| **Milestone 5 & 6: Reverse Stress, Recovery & Fair Benchmark** (Sec. 11) | `src/lib/server/intelligence-twin.ts`, `src/lib/server/execution-recovery.ts`, `tests/fixtures/unseen-objectives-0905.mjs`, `tests/fixtures/benchmark-0906.mjs` | `tests/phase-0904.test.mjs`, `tests/phase-0906.test.mjs` | **Implemented** (32-scenario / 9-ablation benchmark `8/8` passed; `09.07 Config B` blocked: `ANTHROPIC_API_KEY` unset) |

#### B. Nine Core Intelligence Modules Traceability

| # | Intelligence Module | Core Server Implementation | Database / Schema | Verification Test Suites |
|---|---|---|---|---|
| **1** | **Dynamic Liquidity Horizon** | `src/lib/server/world-temporal.ts` (`evaluateTemporalHorizon`, `computeOperationCriticalPath`, `scheduleObligationsByPriority`, `evaluateFundingTimingComparison`), `src/lib/server/intelligence-twin.ts` (`analyzeDynamicLiquidityHorizon`) | `0005_treasury_apis.sql`, `0010_financial_world_model.sql`, `0013_security_hardening.sql` (`obligations.priority`) | `phase-0605.test.mjs`, `phase-0903.test.mjs`, `phase-0906.test.mjs` |
| **2** | **Capability Qualification Engine** | `src/lib/server/intelligence-planner.ts` (`qualifyCapabilities`, `searchCandidateStrategies`), `src/lib/server/world-liquidity.ts` (`inspectMarketLiquidity`) | `0010_financial_world_model.sql`, `0011_intelligence_engine.sql`, `0013_security_hardening.sql` (`asset_snapshots.detail`) | `phase-0602.test.mjs`, `phase-0702.test.mjs`, `phase-0904.test.mjs` |
| **3** | **Adversarial Financial Digital Twin** | `src/lib/server/intelligence-twin.ts` (`simulateStrategiesAdversarialTwin`), `src/lib/server/world-state.ts` (`buildFinancialStateSnapshot`) | `0010_financial_world_model.sql`, `0011_intelligence_engine.sql` | `phase-0601.test.mjs`, `phase-0703.test.mjs`, `phase-0904.test.mjs`, `phase-0906.test.mjs` |
| **4** | **Objective-Level Recovery Engine** | `src/lib/server/intelligence-recovery.ts` (`reconstructRecoveryState`, `planObjectiveRecovery`), `src/lib/server/execution-recovery.ts` (`handleExecutionRecoveryTrigger`, `handleLateArrivalReconciliation`) | `0011_intelligence_engine.sql`, `0012_execution_recovery.sql` | `phase-0706.test.mjs`, `phase-0805.test.mjs`, `phase-0903.test.mjs`, `phase-0904.test.mjs` |
| **5** | **Contextual Evidence Intelligence** | `src/lib/server/world-evidence.ts` (`verifyRecordAuthenticity`), `src/lib/server/ens.ts`, `src/lib/server/memory.ts`, `src/lib/server/world-model.ts` | `0009_web3_infrastructure.sql`, `0010_financial_world_model.sql` | `phase-0505.test.mjs`, `phase-0604.test.mjs`, `phase-0902.test.mjs` |
| **6** | **Financial Debate & Proof Engine** | `src/lib/server/intelligence-proof.ts` (`evaluateDebateAndProof`, `runFinancialDebate`, `verifyStrategyIndependently`), `src/lib/server/execution-safety.ts` | `0011_intelligence_engine.sql`, `0012_execution_recovery.sql` | `phase-0705.test.mjs`, `phase-0802.test.mjs`, `phase-0901.test.mjs`, `phase-0904.test.mjs` |
| **7** | **Intelligence Portfolio Optimizer** | `src/lib/server/intelligence-evidence.ts` (`detectInformationGaps`, `optimizeInformationPortfolio`, `executePortfolioAcquisitions`), `src/lib/server/x402.ts` | `0009_web3_infrastructure.sql`, `0011_intelligence_engine.sql` | `phase-0506.test.mjs`, `phase-0704.test.mjs`, `phase-0902.test.mjs`, `phase-0904.test.mjs` |
| **8** | **Decision Regret Engine** | `src/lib/server/intelligence-regret.ts` (`evaluateDecisionRegret`), `src/lib/server/world-uncertainty.ts` (`evaluateFinancialRisk`) | `0010_financial_world_model.sql`, `0011_intelligence_engine.sql` | `phase-0603.test.mjs`, `phase-0706.test.mjs`, `phase-0903.test.mjs` |
| **9** | **Adaptive Financial World Model** | `src/lib/server/world-adaptive.ts` (`calibrateAdaptiveWorldModel`), `src/lib/server/intelligence-regret.ts` (`runAdaptiveUpdateWithAttribution`) | `0010_financial_world_model.sql` (`observation_quarantine`) | `phase-0606.test.mjs`, `phase-0706.test.mjs`, `phase-0903.test.mjs` |

#### C. Phase 09 Remediation Groups 1–15, Database Hardening & Dependency Audit

| Group / Control | Scope & Fix Summary | Modified Source / Migration Files | Verification Evidence |
|---|---|---|---|
| **Group 1** | Fail-closed ECDSA metadata check in `verifyRecordAuthenticity` | `src/lib/server/world-evidence.ts` | `tests/phase-0902.test.mjs` (`20/20` passed) |
| **Group 2** | Atomic x402 objective cap & Step-3 lock + EVSI hard budget order | `src/lib/server/x402.ts`, `src/lib/server/intelligence-evidence.ts` | `tests/phase-0902.test.mjs` (`20/20` passed) |
| **Group 3** | Non-intermediate settlement filter & post-deadline objective enforcement | `src/lib/server/execution-reconcile.ts`, `src/lib/server/intelligence-recovery.ts` | `tests/phase-0903.test.mjs` (`17/17` passed) |
| **Group 4 (`0013`)** | HMAC-SHA256 scheduler dispatch (`pg_net` secret-free), `scheduler_dispatch_replay`, RLS sweep helper, `expire_agent_runs` tenant isolation, `asset_snapshots.detail`, `obligations.priority` | `db/migrations/0013_security_hardening.sql`, `src/lib/server/db.ts`, `src/app/api/agent/process/route.ts`, `src/lib/server/monitoring.ts`, `src/lib/server/agent.ts`, `src/lib/server/treasury.ts`, `src/lib/server/store.ts`, `src/app/api/workspaces/[id]/obligations/**` | **Complete**: `db:migrate` `0013` applied live (exit `0`); `npm test` (`357/357`); sequential `postgres.test.mjs` (`10/10`) & `auth.test.mjs` (`10/10` pass, `2` skipped) |
| **Group 5** | Daily limit TOCTOU `workspaces FOR UPDATE`, cross-channel spend aggregation, non-stablecoin valuation | `src/lib/server/execution-safety.ts`, `src/lib/server/store.ts`, `src/lib/server/execution-lifecycle.ts` | `tests/phase-0901.test.mjs` (`25/25` passed) |
| **Group 6** | `binding.mode` signing authority, dual-control separation, monotonic `attemptNumber` post-precheck | `src/lib/server/execution-safety.ts`, `src/lib/server/execution-coordinator.ts`, `src/lib/server/execution.ts`, `src/lib/server/execution-lifecycle.ts` | `tests/phase-0901.test.mjs` (`25/25` passed) |
| **Group 7** | Strict `importLocalWorkspace`, status-only `updateObjective` policy validation, `listObjectives` `requireRole` | `src/lib/server/store.ts` | `tests/phase-0901.test.mjs` (`25/25` passed) |
| **Group 8** | Immediate revocation cache invalidation, `MEMORY_SQL` revoked-provider join, `APPROVERS` escalation guard | `src/lib/server/memory.ts`, `src/lib/server/world-model.ts`, `src/lib/server/world-state.ts`, `src/lib/server/ens.ts` | `tests/phase-0902.test.mjs` (`20/20` passed) |
| **Group 9** | 128-bit IPv6/NAT64/`fe80::/10`/trailing-dot/`.localhost` SSRF, `redirect: "manual"` RPCs, reverse ENS match, fixed-point sanitizer | `src/lib/server/contracts.ts`, `src/lib/server/agent-identity.ts`, `src/lib/server/uniswap.ts`, `src/lib/server/ens.ts`, `src/lib/server/x402.ts` | `tests/phase-0902.test.mjs` (`20/20` passed) |
| **Group 10** | Verified terminal revert preservation & per-metric MAD quarantine isolation (`failure_rate` integrity) | `src/lib/server/world-adaptive.ts` | `tests/phase-0903.test.mjs` (`17/17` passed) |
| **Group 11** | Recovery opening confirmed baseline sum (`50M` vs `70M` shortfall) | `src/lib/server/execution-recovery.ts`, `src/lib/server/intelligence-recovery.ts` | `tests/phase-0903.test.mjs`, `tests/phase-0904.test.mjs` (`09.04(b)` passed) |
| **Group 12** | Causal Twin edge latency, `no_action` & exact-quote feasibility, `min_treasury_reserve` currency alignment, `"uniswap-swap"` policy mapping, multi-chunk dedup | `src/lib/server/intelligence-planner.ts`, `src/lib/server/intelligence-proof.ts`, `src/lib/server/intelligence-twin.ts`, `src/lib/server/intelligence-evidence.ts` | `tests/phase-0904.test.mjs` (`34/34` passed), `tests/phase-0703.test.mjs` (`7/7` passed) |
| **Group 13** | Native agent `local-swap` execution without `submitHook`, atomic Phase D `auditRecordId` finalization & DAG `execution_id` linking | `src/lib/server/execution-engine.ts`, `src/lib/server/execution-lifecycle.ts`, `src/lib/server/execution-reconcile.ts` | **Complete**: Offline + **Live native Testnet (`LIVE 09.08`)** `tests/phase-0908.test.mjs` **`6/6` passed** (`0.45956921 HBAR`, swap `0.0.11746090@1796543898.086434269`, HCS `0.0.11756615` seq `2`) |
| **Group 14** | Temporal `fund_immediately` / `staged_funding` / `wait_and_defer` comparison & opportunity cost (`evaluateFundingTimingComparison`) | `src/lib/server/world-temporal.ts`, `src/lib/server/intelligence-engine.ts`, `src/types/world-model.ts`, `src/types/intelligence.ts` | **Complete**: `tests/phase-0906.test.mjs` **`8/8` passed** (`32` scenarios, `9` ablations) |
| **Group 15** | Priority-aware competing obligation scheduling (`obligations.priority` `1..100`, `scheduleObligationsByPriority`) | `db/migrations/0013_security_hardening.sql`, `src/lib/server/store.ts`, `src/lib/server/world-temporal.ts`, `src/types/finance.ts`, obligations API routes | **Complete**: `tests/phase-0906.test.mjs` **`8/8` passed** + `npm test` **`357/357` passed** |
| **Live DB Audit** | Live PostgreSQL catalog check post-`0013`: `0` public tables with `rowsecurity = false`; `0` `anon`/`authenticated` `role_table_grants` in `public`; `14` `SECURITY DEFINER` functions all in `axiom_private` with `search_path=""`. **Limitation**: `cron.job` (`permission denied`) & official Supabase Security Advisor API unavailable without `SUPABASE_SERVICE_ROLE_KEY` / Management API. | `db/migrations/0013_security_hardening.sql` | Executed read-only SQL catalog query against live Supabase DB |
| **Prod Deps (`npm audit --omit=dev`)** | `14` alerts (`0` critical, `13` high, `1` moderate) confined to transitive Hedera/WalletConnect packages (`@hashgraph/hedera-agent-kit` has no upstream fix; auto-fix forces semver-major downgrade breaking `@hashgraph/hedera-wallet-connect`). | `package.json`, `package-lock.json` | Verified via `npm audit --omit=dev --json` (`total: 14`, `high: 13`, `moderate: 1`) |

### 4.4 Preserved Pre-Fix Benchmark Baseline (`benchmark-results-0906.json`, v1, 15 Scenarios)

Preserved verbatim from the pre-remediation baseline ([docs/phase-09-checkpoint.md](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/docs/phase-09-checkpoint.md#L107-L114)) prior to post-fix expanded benchmarking:
- **`baseline_rule_bot`**: `35.71%` goal satisfaction (`33.33%` overall), `-$4,196.80` net value preserved, `33.33%` deadline compliance, `$15,400.00` unnecessary capital spend, `$0.00` avoided premature liquidation, `0.00%` disrupted recovery.
- **`axiom_no_twin`**: `42.86%` goal satisfaction (`40.00%` overall), `+$12,838.35` net value preserved, `46.67%` deadline compliance, `$7,100.00` unnecessary capital spend, `$8,300.00` avoided premature liquidation, `100.00%` disrupted recovery.
- **`axiom_no_evsi`**: `42.86%` goal satisfaction (`40.00%` overall), `+$12,802.85` net value preserved, `$39.00` probe spend (`-1.0` ROI), `100.00%` disrupted recovery.
- **`axiom_no_challenger`**: `42.86%` goal satisfaction (`40.00%` overall), `+$12,838.35` net value preserved, `100.00%` disrupted recovery.
- **`axiom_full`**: `42.86%` goal satisfaction (`40.00%` overall), `+$12,838.35` net value preserved, `+$1,135.676667` mean delta vs `baseline_rule_bot` (`W/T/L = 6/5/4`, permutation `p = 0.16796875`), `+$0` delta vs No-Twin / No-Challenger (`W/T/L = 0/15/0`) due to pre-fix upstream Twin/Proof/Planner defects since remediated in Groups 11–12.
- **`module0907ConfigB`**: **BLOCKED** (`ANTHROPIC_API_KEY` unset; 7-tool ReAct harness verified fail-closed without fabricated LLM completions).

---

## 5. Consolidated Engineering Fix Plan (Priority-Ordered for Lead Integration)

All confirmed defects across Modules `09.01`–`09.08` and Section 11 are deduplicated below into exact, non-overlapping Lead patches across `db/` and `src/lib/server/`.

### P0 — Critical Financial Safety, Authorization & Settlement Integrity Fixes
1. **Fail-Closed ECDSA Envelope Verification (`09.02 #3b`)** — `src/lib/server/world-evidence.ts:427-436`:
   - Remove `{ valid: true }` fallback when `!hasFullEnvelope`; fail closed (`{ valid: false, reason: "Incomplete signed evidence envelope metadata." }`).
2. **Concurrent x402 Objective Budget Race (`09.01 #5.3` + `09.02 #5b`)** — `src/lib/server/x402.ts:1805-1822, 1912-1950`:
   - Re-check BOTH `policy.maxIntelligenceBudgetUsdc` AND `objectives.max_intelligence_budget_usdc` inside Step-3 `preSettle` under advisory/row lock (`FOR UPDATE`), and count `'verifying'` rows cleanly or lock objective row.
3. **Post-Deadline Settlement Enforcement (`09.03 #2.3`)** — `src/lib/server/execution-reconcile.ts:2534-2675`:
   - Parse `objRow.deadline` inside `evaluateObjectiveSettlementInTx`; exclude post-deadline confirmed ops and snapshots/observations (`obsMs > deadlineMs` / `confirmedMs > deadlineMs`) from `completed` attainment and surface `expired` / `lateSettledAmount` explicitly.
4. **Migration `db/migrations/0013_security_hardening.sql` + `SCHEMA_VERSION` (`src/lib/server/db.ts`)**:
   - **CRON `pg_net` secret removal (`09.01 #6.3`)**: Enable `pgcrypto` (if not already) or compute bounded HMAC-SHA256 signature (`extensions.hmac(dispatch::text || '.' || ts::text, secret, 'sha256')`) in updated `axiom_private.dispatch_sweep()` passing `X-Axiom-Signature`, `X-Axiom-Timestamp`, `X-Axiom-Dispatch-Id` — NEVER `'Authorization: Bearer ' || secret`. Update `src/app/api/agent/process/route.ts` to accept verified HMAC signature with bounded timestamp window + replay protection (while preserving compatibility with explicit unit tests or updating `tests/phase-0406.test.mjs` intentionally if Bearer fallback is removed/flagged!).
   - **Background Execution Sweep RLS Helper (`09.01 #6.2`)**: Add `axiom_private.list_active_execution_plans_for_sweep(p_statuses text[], p_limit integer)` (`SECURITY DEFINER`, `set search_path = ''`, asserting `axiom_private.current_user_id() is null`), revoke from `public`, grant to `axiom_app`. Update `execution-lifecycle.ts:2201-2238` to use it inside `transaction(db, null, ...)`.
   - **`expire_agent_runs` Tenant Isolation (`09.01 #6.4`)**: Replace `axiom_private.expire_agent_runs(uuid)` so when `current_user_id() is not null`, loop filters `axiom_private.is_workspace_member(workspace_id)` and increments `n` only when row was actually aborted (zero cross-tenant counts).
   - **Schema Support for Section 11 Gaps (`Gap 4` & `Gap 6`)**:
     - `alter table asset_snapshots add column if not exists detail jsonb not null default '{}'::jsonb;` (updating `treasury.ts` to populate `tokenAssociated` + `blockOrConsensusRef` from `inspectHederaAccount`).
     - `alter table obligations add column if not exists priority integer not null default 50 check (priority between 1 and 100);` (updating `store.ts`, `world-state.ts`, `world-temporal.ts`, `intelligence-planner.ts` to incorporate obligation priority cleanly).

### P1 — High-Severity Security, Spend Cap, Cache & Reconciliation Fixes
5. **Spend Cap Cumulative & TOCTOU Hardening (`09.01 #5.2, #3.4, #3.5, #3.2, #3.3`)** — `src/lib/server/execution-safety.ts`, `execution-lifecycle.ts`, `store.ts`:
   - Acquire `select id from workspaces where id = $1 for update` at the start of `authorizeExecutionPlan`.
   - Aggregate `authorizations` (non-revoked active), settled/settling `x402_payments`, and external `cross_chain_transfers` into `dailyUsed`.
   - Enforce cumulative `approved/active` CapEx & execution cost per `objective_id` against `effectiveCapEx` & `maxExecCostCap`.
   - Advance `objectives.status = 'executing'` inside `stepExecutionLifecycle` when starting from `'authorized'`, and block `updateObjective` whenever non-terminal `execution_plans` (`executing`/`authorized`/`recovering`) exist.
   - Fail closed (or require verified USD oracle valuation) when non-stablecoin operations lack `opUsdc` in `estimatePlanMaxAmountUsdc` instead of returning `{ totalUsdc: maxTotalFeesUsdc }`.
6. **`validateOperationSigningAuthority` Agent Mode & Post-Precheck Attempts (`09.01 #4.3, #4.4, #5.4, #4.2`)** — `src/lib/server/execution-lifecycle.ts`:
   - Read `(scopePayload.mode ?? scopeBinding?.mode ?? expectedEffects.mode ?? planPayload.mode ?? "wallet")` and `scopeBinding?.signerAccount` so `'agent'` mode never silently downgrades to `'wallet'` or bypasses `allowAgentExecution === false`.
   - Allocate next monotonic `attemptNumber` (`max(attempt_number) + 1` from `execution_submission_attempts`) instead of relying solely on `submission_count + 1` so `retry_safe` never hits `ON CONFLICT DO NOTHING`.
   - Enforce auth non-revoked/unexpired inside `controlExecutionPlan('start')` & `claimEligiblePlanOperations`; enforce distinct authorizer vs executor in multi-approver/operator workspaces (`4.2`, configurable cleanly when single owner exists or strictly enforced when multiple distinct `WRITERS`/`APPROVERS` exist).
7. **Policy/Objective Validation & `listObjectives` Membership (`09.01 #2.2, #2.3, #2.4, #1.4`)** — `src/lib/server/store.ts`:
   - Default `insertPolicy` / `importLocalWorkspace` to full validation (`strict = true`), validate imported `'created'` objectives & status-only `draft -> created` transitions via `validateObjectiveAgainstPolicy`, check `BigInt(baseUnits) > 0n` post-conversion in `usdcFromNumber`, and add `await requireRole(tx, userId, workspaceId, ALL_MEMBERS)` inside `listObjectives`.
8. **Revocation Cache Invalidation, Memory SQL, Provider Escalation & Reverse ENS (`09.02 #1c, #1d, #1e, #3c`)**:
   - Call `clearWorldModelCache(workspaceId)` inside `setProviderAuthorization` / `applyProviderRevocationInvalidation` and add `evidence_providers` / `evidence_records` latest timestamps to `world-state.ts` `revisionHash`.
   - Join `evidence_providers p` in `src/lib/server/memory.ts:56-60` requiring `p.revoked_at is null and p.authorization_status = 'authorized'` and `(ev.expires_at is null or ev.expires_at > now())` for `'verified'`.
   - Require `APPROVERS` whenever modifying `maxPriceUsdc` or `authorizationScope` in `ens.ts:1065-1066` (and preserve existing limits on conflict upsert); require `reverseMatch === true` before allowing `"authorized"` in `ens.ts:1122-1128`.
9. **SSRF & Sanitization Complete Hardening (`09.02 #4b, #4c, #4d, #2c, #2d, #2e`)** — `src/lib/server/contracts.ts`, `ens.ts`, `agent-identity.ts`, `uniswap.ts`, `x402.ts`:
   - Normalize trailing dots and block `.localhost` in `contracts.assertExternalHttpsUrl` (`#77-86`); decode hex IPv4-mapped IPv6 (`::ffff:7f00:1`) and full `fe80::/10` (`fe8`..`feb`), `fec0::/10`, `fc00::/7` via 128-bit CIDR logic in `isPrivateOrReservedIp`.
   - Enforce `assertExternalHttpsUrl` + `fetchOptions: { redirect: "manual" }` on custom `rpcUrl` in `ens.ts`, `agent-identity.ts`, `uniswap.ts` (allowing localhost HTTP only in explicit dev/test flag if needed by unit tests!).
   - Loop `sanitizeProviderPayload` HTML/tag stripping until fixed point, block `data:image/svg+xml` and all active `data:` MIME types, flag `JSON.parse` fallback as `"invalid_json"` -> `'unverified'`, and sanitize all decoded fields in `parsePaymentRequiredHeader` / `parsePaymentResponseHeader`.
10. **Adaptive Tail-Risk Preservation (`09.03 #4.4`)** — `src/lib/server/world-adaptive.ts`:
    - Count verified terminal reverted operations (`status in ('confirmed', 'failed')` with verified `transaction_id`) as reconciled (`hasConfirmedOperation` / `hasVerifiedTerminalOperation`) so reverts never quarantine into `unreconciled_execution`.
    - Scope MAD outlier checks per-metric only, never skip verified `failed` executions or cross-contaminate `failure_rate` via global `newlyQuarantinedMadIds`.
11. **Recovery Settlement Double-Count & Baseline Drop (`09.03 #1.4` + `09.04 #2`)**:
    - `intelligence-recovery.ts:759-771`: Filter `settlement_outcome` rows strictly to `settlementAsset.network`, `settlementAsset.assetId`, non-intermediate `operationKind`, and matching `destinationAccountId` recipient.
    - `execution-recovery.ts:818-824`: Sum pre-execution confirmed settlement baseline + post-snapshot confirmed execution acquisitions cleanly (`evaluateObjectiveSettlementInTx` parity) instead of `maxUnits(baselineWorldSettled, explicitConfirmed)`.
12. **Horizon Shortfall, Twin Self-Block, Planner Union & Chunking (`09.03 #5.1a` + `09.04 #1, #3, #4, #5` + `09.06` Root Causes)**:
    - `intelligence-twin.ts:604-607`: Fix `projectedShortfall` when `targetBalance === null` -> `exactSubFloorZero(exactAdd(effectiveReserve, effectiveCommitments), currentlyAvailable)` (subtracting `currentlyAvailable` accurately without double-counting `overdueTotal`).
    - `intelligence-twin.ts:1247-1355` + `intelligence-proof.ts:696-716, 1362-1389, 1628-1682`:
      - Exempt `no_action` cleanly from execution stress shortfalls; compute congestion delay strictly on actionable execution/bridge edges (not read-only `inspect`/`quote`/`reconcile` nodes) so local swaps don't pick up `+1800s`; evaluate `partial_capital_availability` reserve/source availability without mechanically slashing settled output of already-covered exact-quote local routes into `robustFeasible = false`.
      - Fix `min_treasury_reserve` subtraction in `intelligence-proof.ts:1362-1389` so HBAR-funded swaps deduct USDC-only outlays from USDC treasury reserves rather than total settlement target.
    - `intelligence-planner.ts:504-506` & chunk builder (`2203, 2514-2553`): Map `"uniswap-swap"` onto `"cross-chain-transfer"` / `"local-swap"` policy permissions cleanly; merge duplicate `(network, assetId, role)` allocations across split chunks; sum all delivery nodes cleanly in `verifyStrategyIndependently`; set `reconcile` `inputs.amount = "0"` / exempt read-only reconcile nodes from `max_per_operation_limit`.
13. **Phase 08 Native Live `local-swap`, Phase D Finalization & DAG `execution_id` (`09.08`)**:
    - `execution-engine.ts:275-290`: Wire native SaucerSwap V1 (`saucerswap.ts`) & HTS transfer/associate handlers for `authInfo.mode === "agent"` using `agentSigner()` inside `buildProductionLifecycleDeps`.
    - `execution-reconcile.ts:3034-3056` + `execution-lifecycle.ts:1922-1931`: Do not prematurely transition `execution_plans.status = 'completed'` before Phase D executes `final_settlement` audit + `objectives.status = 'completed'` + HCS anchor (`auditRecordId`), OR execute Phase D cleanly whenever `completionAuditRecordId` is unset.
    - `execution-reconcile.ts:2908-2995, 3475`: Link or record `finalized` allocation & `settlement_outcome` / `execution_cost` metrics properly for Phase 08 DAG plans cleanly.

### P2 — Section 11 Feature Completion (Gaps 2, 3, 4, 6)
14. **Explicit Temporal Decision Modes & Opportunity Cost (`Gap 2`, `Gap 3`)** — `src/types/intelligence.ts`, `src/lib/server/intelligence-planner.ts`, `intelligence-twin.ts`:
    - Surface explicit strategy evaluation comparing `fund_immediately` vs `staged_funding` (tranching across obligation due windows) vs `wait_and_defer` when settlement buffer already covers near-term obligations, including deterministic opportunity cost (`slippage + fee + foregone liquidity buffer cost`) in candidate tradeoff metadata.
15. **Priority-Aware Obligation Scheduling (`Gap 4`)** — `db/migrations/0013_security_hardening.sql`, `store.ts`, `world-temporal.ts`, `intelligence-planner.ts`:
    - Persist numeric `priority` (`1`–`100`) on `obligations` and break same-window/competing allocation ties deterministically by priority + deadline.

---

## 6. Detailed Next Execution Instructions (Remaining Prompt Runbook)

Once you are ready to proceed with implementation and final sign-off, execute these remaining steps from the original Phase 09 prompt in strict order:

1. **Step 1 — Write DB Migration `0013_security_hardening.sql` & Update `SCHEMA_VERSION`**:
   - Create `db/migrations/0013_security_hardening.sql` fixing `axiom_private.dispatch_sweep()` (HMAC signature headers — zero plaintext secret in `pg_net`), adding `axiom_private.list_active_execution_plans_for_sweep(...)`, patching `axiom_private.expire_agent_runs(...)` tenant isolation, and adding `asset_snapshots.detail` + `obligations.priority`.
   - Update `SCHEMA_VERSION` in `src/lib/server/db.ts` to `"0013_security_hardening.sql"`.
   - Update `src/app/api/agent/process/route.ts` (and verify/update `tests/phase-0406.test.mjs` intentionally without weakening auth!) for HMAC signature verification + timestamp replay window.

2. **Step 2 — Implement All P0/P1/P2 Shared Server Fixes**:
   - Patch `contracts.ts`, `ens.ts`, `agent-identity.ts`, `uniswap.ts`, `x402.ts`, `memory.ts`, `store.ts`, `treasury.ts`, `world-state.ts`, `world-model.ts`, `world-adaptive.ts`, `intelligence-planner.ts`, `intelligence-twin.ts`, `intelligence-proof.ts`, `intelligence-recovery.ts`, `execution-safety.ts`, `execution-engine.ts`, `execution-lifecycle.ts`, `execution-reconcile.ts`, `execution-recovery.ts`.

3. **Step 3 — Apply Live Supabase Migration & Audit Database Security**:
   - Run `npm run db:migrate` to apply `0013_security_hardening.sql` onto live Supabase PostgreSQL.
   - Check Supabase Security Advisor status honestly (explicitly note `SUPABASE_SERVICE_ROLE_KEY` is unset and no Supabase Management MCP is connected; execute read-only SQL catalog checks for RLS coverage, `SECURITY DEFINER` `search_path`, and `anon`/`authenticated` grants cleanly without mislabeling custom SQL checks as official Supabase Security Advisor output).

4. **Step 4 — Re-Run & Verify All Phase 09 Suites + Regenerate `benchmark-results-0906.json`**:
   - Run all focused suites (`phase-0901.test.mjs`, `phase-0902.test.mjs`, `phase-0903.test.mjs`, `phase-0904.test.mjs`, `phase-0906.test.mjs`, `phase-0908.test.mjs`) until every `[DEFECT]` assertion passes cleanly without weakening a single assertion!
   - Re-run `tests/fixtures/benchmark-0906.mjs` after Twin/Planner/Snapshot fixes so `tests/fixtures/benchmark-results-0906.json` reflects genuine post-fix separation between `axiom_full`, `axiom_no_twin`, `axiom_no_evsi`, `axiom_no_challenger`, and `baseline_rule_bot`, keeping `09.07 Config B` honestly marked `BLOCKED: ANTHROPIC_API_KEY not configured` unless key is provided.
   - Run ONE final controlled bounded (`<= 1 HBAR`) end-to-end live verification on `09.08` ONLY if needed to prove native Phase 08 execution + Phase D `auditRecordId` completion on-chain without excessive Testnet spend.

5. **Step 5 — Complete Regression, Live DB/Auth, Build & Smoke Gate (Section 13)**:
   - Run sequentially/cleanly after the **final** code edit:
     - `npm run lint`
     - `npm run typecheck`
     - `npm test` (must pass `100%` of `phase-0302..0908` tests with zero failures!)
     - `npm run test:db` (verify live `tests/integration/postgres.test.mjs` & `tests/integration/auth.test.mjs` against live Supabase at `0013_security_hardening.sql`)
     - `npm run build`
     - `npm run test:smoke`

6. **Step 6 — Update `README.md` (Section 14) & Final Report (Section 15)**:
   - Update `README.md` with reproducible Phase 09 test/benchmark instructions, verified metrics tables, genuine Hedera Testnet transaction evidence + HashScan links (`0.0.11746090@1796478490.550733161`, `0.0.11746090@1796531242.531230891`, `0.0.11746090@1796543898.086434269`, HCS `0.0.11756615`), original proposal compliance findings, and honest unresolved credential/protocol blockers (`ANTHROPIC_API_KEY`, `UNICHAIN_RPC_URL`, `X402_FACILITATOR_URL`, `SUPABASE_SERVICE_ROLE_KEY`, Mainnet gate).
   - Deliver the final Section 15 Completion Report cleanly in chat without pushing to GitHub or deploying.

---

## 7. Post-Fix Expanded Benchmark Results (`benchmark-results-0906.json`, v2: `32` Scenarios, `9` Module Ablations)

> **Reproducibility**: Generated via `node --import ./tests/helpers/register-alias.mjs tests/fixtures/benchmark-0906.mjs --write` and verified by `tests/phase-0906.test.mjs` (**`8/8` passed**, `0` failed, `0` skipped, `423293.84ms`). Pre-fix `15`-scenario numbers remain preserved untouched in Sections `3.5` and `4.4`.
> **Scenario Breakdown**: `32` scenarios total (`27` recoverable, `5` disrupted, `5` unrecoverable/safety abstention cases). Operational selection excludes synthetic 25% input-haircut `partial_capital_availability` while still recording `finding1RawTwinAllFalse` diagnostics (`benchmark-results-0906.json`).

### 7.1 Full 11-Configuration Comparative Scorecard (`N = 32`)

| Configuration | Goal Sat. (`%`) | Overall Sat. (`%`) | Net Value Preserved (`USD`) | Median (`IQR`) `USD` | Deadline Comp. (`%`) | Safety Viol. (`# / %`) | Abstention Acc. (`%`) | Unnec. Capital (`USD`) | Avoided Premature Liq. (`USD`) | Info Acq. ROI | Mean Regret (`USD`) | Disrupted Recovery (`%`) | Mean Runtime (`ms`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Baseline (Conventional Rule Bot)** | `33.33%` | `28.13%` | `-$68,706.50` | `-$93.50` (`$549.09`) | `28.13%` | `11` (`34.38%`) | `84.38%` | `$112,400.00` | `$0.00` | `null` (`$0`) | `$5,877.57` | `0.00%` | `1.043` |
| **Ablation 1 (`axiom_no_horizon`)** | `96.30%` | `81.25%` | `$19,548.07` | `$2,794.83` (`$855.97`) | `96.88%` | `1` (`3.13%`) | `100.00%` | `$94,000.00` | `$33,900.00` | `38.9286` | `$3,119.61` | `100.00%` | `33.472` |
| **Ablation 2 (`axiom_no_qualification`)** | `92.59%` | `78.13%` | `$109,164.88` | `$2,990.10` (`$902.50`) | `90.63%` | `3` (`9.38%`) | `96.88%` | `$0.00` | `$123,700.00` | `38.9286` | `$319.09` | `100.00%` | `27.154` |
| **Ablation 3 (`axiom_no_twin`)** | `88.89%` | `75.00%` | `$111,236.77` | `$2,990.35` (`$926.22`) | `90.63%` | `1` (`3.13%`) | `100.00%` | `$600.00` | `$128,100.00` | `38.9286` | `$254.34` | `100.00%` | `19.037` |
| **Ablation 4 (`axiom_no_recovery`)** | `85.19%` | `71.88%` | `$99,172.11` | `$2,891.55` (`$1,270.28`) | `84.38%` | `2` (`6.25%`) | `96.88%` | `$6,800.00` | `$121,900.00` | `38.9286` | `$631.36` | `0.00%` | `20.534` |
| **Ablation 5 (`axiom_no_evidence_intel`)** | `96.30%` | `81.25%` | `$116,236.67` | `$2,990.10` (`$925.68`) | `96.88%` | `0` (`0.00%`) | `100.00%` | `$0.00` | `$128,700.00` | `38.9286` | `$98.09` | `100.00%` | `22.529` |
| **Ablation 6 (`axiom_no_challenger`)** | `92.59%` | `78.13%` | `$110,247.67` | `$2,891.98` (`$981.12`) | `90.63%` | `1` (`3.13%`) | `96.88%` | `$0.00` | `$125,700.00` | `38.9286` | `$285.25` | `100.00%` | `22.722` |
| **Ablation 7 (`axiom_no_evsi`)** | `96.30%` | `81.25%` | `$110,681.62` | `$2,893.38` (`$1,125.12`) | `96.88%` | `0` (`0.00%`) | `100.00%` | `$5,500.00` | `$123,200.00` | `-1.0000` (`$57.00`) | `$271.69` | `100.00%` | `9.321` |
| **Ablation 8 (`axiom_no_regret`)** | `96.30%` | `81.25%` | `$101,196.37` | `$2,891.98` (`$854.54`) | `96.88%` | `0` (`0.00%`) | `100.00%` | `$15,000.00` | `$113,700.00` | `38.9286` | `$568.10` | `100.00%` | `22.026` |
| **Ablation 9 (`axiom_no_adaptive`)** | `92.59%` | `78.13%` | `$113,605.75` | `$2,990.10` (`$1,075.54`) | `93.75%` | `0` (`0.00%`) | `100.00%` | `$0.00` | `$128,700.00` | `38.9286` | `$180.31` | `100.00%` | `22.834` |
| **AXIOM Full (`axiom_full`)** | **`100.00%`** | **`84.38%`** | **`$119,375.67`** | **`$2,991.75`** (`$801.91`) | **`100.00%`** | **`0` (`0.00%`)** | **`100.00%`** | **`$0.00`** | **`$128,700.00`** | **`38.9286`** (`$3.50`) | **`$0.00`** | **`100.00%`** | `21.272` |

### 7.2 Paired Statistical Comparisons (`N = 32`, `4,000` Bootstrap Iterations, `seed = 20260906`)

| Comparison (`axiom_full` vs) | `W / T / L` | Mean Delta (`USD`) | Median (`IQR`) Delta | Exact Sign `p` | Exact Wilcoxon `p` | Paired Perm. `p` | Bootstrap 95% CI (`USD`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `baseline_rule_bot` | `29 / 3 / 0` | `+$5,877.57` | `+$3,062.25` (`$1,983.63`) | `0` | `0` | `0.00002` | `[+$2,959.59, +$11,179.00]` |
| `axiom_no_horizon` | `4 / 28 / 0` | `+$3,119.61` | `$0.00` (`$0.00`) | `0.125` | `0.125` | `0.125` | `[+$63.23, +$8,711.43]` |
| `axiom_no_qualification` | `3 / 29 / 0` | `+$319.09` | `$0.00` (`$0.00`) | `0.25` | `0.25` | `0.25` | `[$0.00, +$750.37]` |
| `axiom_no_twin` | `3 / 29 / 0` | `+$254.34` | `$0.00` (`$0.00`) | `0.25` | `0.25` | `0.25` | `[$0.00, +$568.43]` |
| `axiom_no_recovery` | `5 / 27 / 0` | `+$631.36` | `$0.00` (`$0.00`) | `0.0625` | `0.0625` | `0.0625` | `[+$151.41, +$1,247.71]` |
| `axiom_no_evidence_intel` | `1 / 31 / 0` | `+$98.09` | `$0.00` (`$0.00`) | `1` | `1` | `1` | `[$0.00, +$294.28]` |
| `axiom_no_challenger` | `3 / 29 / 0` | `+$285.25` | `$0.00` (`$0.00`) | `0.25` | `0.25` | `0.25` | `[$0.00, +$641.85]` |
| `axiom_no_evsi` | `4 / 28 / 0` | `+$271.69` | `$0.00` (`$0.00`) | `0.125` | `0.125` | `0.125` | `[+$0.75, +$576.66]` |
| `axiom_no_regret` | `2 / 30 / 0` | `+$568.10` | `$0.00` (`$0.00`) | `0.5` | `0.5` | `0.5` | `[$0.00, +$1,607.98]` |
| `axiom_no_adaptive` | `2 / 30 / 0` | `+$180.31` | `$0.00` (`$0.00`) | `0.5` | `0.5` | `0.5` | `[$0.00, +$456.81]` |

- **Module `09.07` Standard ReAct LLM (`Config B`)**: **`BLOCKED: ANTHROPIC_API_KEY not configured`** (`liveExecuted: false`, `mode: "blocked_missing_credential"`, `metrics: null`, `scenarioResults: []`; 7 identical JSON-schema tools verified fail-closed).

---

## 8. Final Verification Gate & Readiness Status

### 8.1 Post-Edit Section 11 Verification Gate (Verbatim Results)

Executed sequentially after all final code/test edits (`src/`, `db/`, `tests/` frozen):

| Command | Exit Code | Verbatim Counts & Scope |
| :--- | :---: | :--- |
| `npm.cmd run lint` | `0` | `0` errors, `32` warnings across `src/` and `tests/` |
| `npm.cmd run typecheck` | `0` | `next typegen && tsc --noEmit` — `Types generated successfully` |
| `npm.cmd test` | `0` | **`357` tests: `357` passed, `0` failed, `0` skipped** (`1` top-level suite, `194182.21ms`, covering `phase-0302`..`0908` + `unit-core`) |
| `npm.cmd run build` | `0` | `next build` compiled in `3.1s`, TypeScript `9.4s`, `31/31` static pages in `1619ms` |
| `npm.cmd run test:db` *(parallel)* | `1` | `22` tests: `17` passed, `3` failed, `2` skipped (`349312.79ms`) — parallel `postgres.test.mjs` + `auth.test.mjs` hit transient Supabase session-pooler contention (`503 Database is busy; retry shortly` at `auth.test.mjs:185`, `auth.test.mjs:292->350`, `postgres.test.mjs:153`) |
| `postgres.test.mjs` *(sequential)* | `0` | **`10` tests: `10` passed, `0` failed, `0` skipped** (`58892.77ms`, live Supabase schema `0013_security_hardening.sql`, concurrency locks, RLS isolation, Data API `401`) |
| `auth.test.mjs` *(sequential)* | `0` | **`12` tests: `10` passed, `0` failed, `2` skipped** (`205081.14ms`; `concurrent requests` & HMAC `background sweep` both passed; 2 skipped: SIWE URI server config & `AXIOM_LIVE_SWAP=1` unset) |
| `npm.cmd run test:smoke` | `0` | `SMOKE_OK: 21 routes and /api/health returned HTTP 200.` |

### 8.2 Section 15 Executive Readiness Summary

1. **Original Roadmap Completion (`09.01`–`09.08`)**: All 8 Phase 09 modules and Remediation Groups `1`–`15` are implemented and verified (`357/357` unit/phase tests passing, `8/8` in `phase-0906.test.mjs`, `6/6` in `LIVE 09.08` `phase-0908.test.mjs`).
2. **Original Proposal Compliance**: Audited against [AXIOM_4.0_Project_Proposal.docx](file:///c:/Users/UJJWAL%20KUMAR/Desktop/Axiom/AXIOM_4.0_Project_Proposal.docx) (Section 4.3 traceability matrix). All 9 intelligence modules, `obligations.priority`, `asset_snapshots.detail`, and `fund_immediately` / `staged_funding` / `wait_and_defer` + opportunity cost comparisons are implemented; live Unichain/x402/LLM paths remain fail-closed when credentials are unset.
3. **Security Findings**: `0013_security_hardening.sql` applied live (`exit 0`), replacing plaintext `CRON_SECRET` headers in `pg_net` with RFC 2104 HMAC-SHA256 + `scheduler_dispatch_replay`, adding RLS sweep helpers, tightening `expire_agent_runs` tenant isolation, and hardening x402, ECDSA, ENS, SSRF, spend-cap, and dual-control checks. Live PostgreSQL catalog checks confirmed `0` non-RLS public tables, `0` `anon`/`authenticated` table grants in `public`, and all `14` `axiom_private` `SECURITY DEFINER` functions pinned with `search_path=""`. Official Supabase Security Advisor API was unavailable (`SUPABASE_SERVICE_ROLE_KEY` unset); `npm audit --omit=dev` reports `14` transitive alerts (`13` high, `1` moderate) in Hedera/WalletConnect dependencies without a non-breaking upstream fix.
4. **Financial Verification**: `tests/phase-0903.test.mjs` (`17/17`), `tests/phase-0901.test.mjs` (`25/25`), `tests/phase-0902.test.mjs` (`20/20`), and `tests/phase-0904.test.mjs` (`34/34`, incl. `22/22` unseen scenarios) confirm exact BigInt math, post-deadline exclusion, EVSI net-value accuracy, tail-risk preservation, and recovery baseline accounting.
5. **Benchmark Results**: Pre-fix `15`-scenario baseline (`42.86%` goal sat., `+$12,838.35` net value) is preserved in Sections `3.5` and `4.4`. Post-fix `32`-scenario / `9`-ablation benchmark (`benchmark-results-0906.json` v2) confirms `axiom_full` achieves `100.00%` Goal Satisfaction, `$119,375.67` Net Value Preserved, `100.00%` Deadline Compliance, `0` Safety Violations, `100.00%` Abstention Accuracy, `$0.00` Mean Regret, and `100.00%` Disrupted Recovery, outperforming `baseline_rule_bot` (`W/T/L = 29/3/0`, `p = 0.00002`) and all `9` module ablations (`0` losses). `09.07 Config B` remains honestly `BLOCKED: ANTHROPIC_API_KEY not configured`.
6. **Genuine On-Chain Evidence**: Native autonomous Testnet execution (`LIVE 09.08`, no `submitHook`, `0.45956921 HBAR <= 1.00 HBAR`) settled swap `0.0.11746090@1796543898.086434269` (`0.20 HBAR -> 9,823 USDC`) and anchored HCS topic `0.0.11756615` seq `2` (`0.0.11746090@1796543908.569917095`), alongside historical tx `0.0.11746090@1796478490.550733161` and discovery run `0.0.11746090@1796531242.531230891`.
7. **Combined Regression Results**: `lint` (`0` errors), `typecheck` (`0`), `npm test` (`357/357`), `build` (`31/31` pages), sequential `test:db` (`20/22` pass, `0` fail, `2` skipped; parallel run `17/22` pass, `3` pool-busy fail, `2` skipped), and `test:smoke` (`21` routes + `/api/health` HTTP `200`).
8. **Final Readiness**: Ready for Testnet/staging demonstration and review with all blocked external credentials (`ANTHROPIC_API_KEY`, `UNICHAIN_RPC_URL`, `UNISWAP_API_KEY`, `X402_FACILITATOR_URL`, `ENS_RPC_URL`, `SUPABASE_SERVICE_ROLE_KEY`), Mainnet execution lock, wallet-mode UI signing, and upstream Hedera/WalletConnect dependency advisories explicitly documented.
