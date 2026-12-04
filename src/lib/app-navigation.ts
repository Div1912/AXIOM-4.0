export const GITHUB_REPOSITORY_URL = "https://github.com/Div1912/AXIOM-4.0";

export type AppNavIconId =
  | "overview"
  | "intelligence"
  | "treasury"
  | "activity"
  | "trust"
  | "settings"
  | "docs"
  | "github";

export interface NavItemConfig {
  id: string;
  label: string;
  href: string;
  icon: AppNavIconId;
  external?: boolean;
}

export interface NavGroupConfig {
  id: string;
  label: string;
  items: NavItemConfig[];
}

export const SIDEBAR_GROUPS: NavGroupConfig[] = [
  {
    id: "workspace",
    label: "Workspace",
    items: [
      { id: "overview", label: "Overview", href: "/app/overview", icon: "overview" },
      { id: "intelligence", label: "Intelligence", href: "/app/intelligence", icon: "intelligence" },
      { id: "treasury", label: "Treasury", href: "/app/treasury", icon: "treasury" },
      { id: "activity", label: "Activity", href: "/app/activity", icon: "activity" },
    ],
  },
  {
    id: "management",
    label: "Management",
    items: [
      { id: "trust", label: "Trust Center", href: "/app/trust", icon: "trust" },
      { id: "settings", label: "Settings", href: "/app/settings", icon: "settings" },
    ],
  },
  {
    id: "resources",
    label: "Resources",
    items: [
      { id: "docs", label: "Documentation", href: "/docs", icon: "docs" },
      {
        id: "github",
        label: "GitHub",
        href: GITHUB_REPOSITORY_URL,
        icon: "github",
        external: true,
      },
    ],
  },
];

export interface ContextualTab {
  label: string;
  href: string;
}

export type AppSectionKey = "intelligence" | "treasury" | "activity";

export const SECTION_TABS: Record<AppSectionKey, ContextualTab[]> = {
  intelligence: [
    { label: "Overview", href: "/app/intelligence" },
    { label: "Objectives", href: "/app/intelligence/objectives" },
    { label: "Strategies", href: "/app/intelligence/strategies" },
    { label: "Digital Twin", href: "/app/intelligence/digital-twin" },
    { label: "Evidence", href: "/app/intelligence/evidence" },
  ],
  treasury: [
    { label: "Overview", href: "/app/treasury" },
    { label: "Assets", href: "/app/treasury/assets" },
    { label: "Wallets", href: "/app/treasury/wallets" },
    { label: "Obligations", href: "/app/treasury/obligations" },
  ],
  activity: [
    { label: "Overview", href: "/app/activity" },
    { label: "Transactions", href: "/app/activity/transactions" },
    { label: "Execution", href: "/app/activity/execution" },
    { label: "Audit Trail", href: "/app/activity/audit" },
  ],
};

export type AppLayoutVariant = "overview" | "intelligence" | "table" | "management";

export interface AppRouteMetadata {
  path: string;
  title: string;
  sectionTitle: string;
  sectionHref: string;
  sectionKey?: AppSectionKey;
  phaseTag: string;
  description: string;
  layout: AppLayoutVariant;
}

export const APP_ROUTES = {
  "/app/overview": {
    path: "/app/overview",
    title: "Treasury Overview",
    sectionTitle: "Overview",
    sectionHref: "/app/overview",
    phaseTag: "Phase 03.03 — Treasury Overview Dashboard",
    description:
      "Primary treasury command view displaying settlement posture, obligation horizons, and workspace readiness.",
    layout: "overview",
  },
  "/app/intelligence": {
    path: "/app/intelligence",
    title: "Intelligence Workspace",
    sectionTitle: "Intelligence",
    sectionHref: "/app/intelligence",
    sectionKey: "intelligence",
    phaseTag: "Phase 04 — Autonomous Financial Intelligence",
    description:
      "Multi-panel reasoning surface coordinating financial objectives, strategy synthesis, counterfactual challenges, and evidence economics.",
    layout: "intelligence",
  },
  "/app/intelligence/objectives": {
    path: "/app/intelligence/objectives",
    title: "Financial Objectives",
    sectionTitle: "Intelligence",
    sectionHref: "/app/intelligence",
    sectionKey: "intelligence",
    phaseTag: "Phase 03.05 — Objective Directory",
    description:
      "Review configured liquidity mandates or define a new settlement objective.",
    layout: "intelligence",
  },
  "/app/intelligence/objectives/new": {
    path: "/app/intelligence/objectives/new",
    title: "New Objective",
    sectionTitle: "Intelligence",
    sectionHref: "/app/intelligence",
    sectionKey: "intelligence",
    phaseTag: "Phase 03.05 — Objective Creation",
    description: "Define your goal. AXIOM finds the strategy.",
    layout: "intelligence",
  },
  "/app/intelligence/strategies": {
    path: "/app/intelligence/strategies",
    title: "Strategy Lab",
    sectionTitle: "Intelligence",
    sectionHref: "/app/intelligence",
    sectionKey: "intelligence",
    phaseTag: "Phase 03.06 — Strategy Lab",
    description: "Compare financial alternatives.",
    layout: "intelligence",
  },
  "/app/intelligence/digital-twin": {
    path: "/app/intelligence/digital-twin",
    title: "Adversarial Digital Twin",
    sectionTitle: "Intelligence",
    sectionHref: "/app/intelligence",
    sectionKey: "intelligence",
    phaseTag: "Phase 04.03 — Adversarial Challenge & Verification",
    description:
      "Stress-test candidate strategies under liquidity shock, relay delay, and symbolic rule invariants prior to execution.",
    layout: "intelligence",
  },
  "/app/intelligence/evidence": {
    path: "/app/intelligence/evidence",
    title: "EVSI Evidence & x402 Probes",
    sectionTitle: "Intelligence",
    sectionHref: "/app/intelligence",
    sectionKey: "intelligence",
    phaseTag: "Phase 04.04 — Information Economics & Attestation",
    description:
      "Evaluate Expected Value of Sample Information before acquiring verified on-demand market feeds via x402.",
    layout: "intelligence",
  },
  "/app/treasury": {
    path: "/app/treasury",
    title: "Treasury Management",
    sectionTitle: "Treasury",
    sectionHref: "/app/treasury",
    sectionKey: "treasury",
    phaseTag: "Phase 03.04 — Capital & Reserve Architecture",
    description:
      "Structured ledger over multi-network treasury reserves, linked non-custodial accounts, and scheduled obligations.",
    layout: "table",
  },
  "/app/treasury/assets": {
    path: "/app/treasury/assets",
    title: "Treasury Assets",
    sectionTitle: "Treasury",
    sectionHref: "/app/treasury",
    sectionKey: "treasury",
    phaseTag: "Phase 03.04 — Read-Only Asset Discovery",
    description:
      "Detailed inventory of Hedera HTS settlement tokens (HBAR, USDC) and optional Unichain reserves.",
    layout: "table",
  },
  "/app/treasury/wallets": {
    path: "/app/treasury/wallets",
    title: "Connected Wallets",
    sectionTitle: "Treasury",
    sectionHref: "/app/treasury",
    sectionKey: "treasury",
    phaseTag: "Phase 03.02 / 03.04 — Non-Custodial Wallet Registry",
    description:
      "Inspect bound Hedera settlement accounts, optional EVM sourcing addresses, and active session status.",
    layout: "table",
  },
  "/app/treasury/obligations": {
    path: "/app/treasury/obligations",
    title: "Treasury Obligations",
    sectionTitle: "Treasury",
    sectionHref: "/app/treasury",
    sectionKey: "treasury",
    phaseTag: "Phase 03.05 — Obligation Schedule",
    description:
      "Track upcoming payment deadlines, settlement asset targets, and projected shortfall thresholds.",
    layout: "table",
  },
  "/app/activity": {
    path: "/app/activity",
    title: "Activity & Records",
    sectionTitle: "Activity",
    sectionHref: "/app/activity",
    sectionKey: "activity",
    phaseTag: "Phase 05 — Execution & Verifiable Telemetry",
    description:
      "Unified operational history spanning wallet transactions, bounded execution runs, and HCS rationale proofs.",
    layout: "table",
  },
  "/app/activity/transactions": {
    path: "/app/activity/transactions",
    title: "Transaction History",
    sectionTitle: "Activity",
    sectionHref: "/app/activity",
    sectionKey: "activity",
    phaseTag: "Phase 05.01 — Settled Transfers & Swaps",
    description:
      "Inspect executed Hedera and Unichain transactions linked to this treasury workspace.",
    layout: "table",
  },
  "/app/activity/execution": {
    path: "/app/activity/execution",
    title: "Execution Runs",
    sectionTitle: "Activity",
    sectionHref: "/app/activity",
    sectionKey: "activity",
    phaseTag: "Phase 05.02 — Deterministic Execution Lifecycle",
    description:
      "Step-by-step settlement timeline, pre-signature safety checks, and execution state transitions.",
    layout: "table",
  },
  "/app/activity/audit": {
    path: "/app/activity/audit",
    title: "HCS Audit Trail",
    sectionTitle: "Activity",
    sectionHref: "/app/activity",
    sectionKey: "activity",
    phaseTag: "Phase 05.03 — Verifiable Consensus Logs",
    description:
      "Immutable Hedera Consensus Service decision hashes, counterfactual comparisons, and safe-halt attestations.",
    layout: "table",
  },
  "/app/trust": {
    path: "/app/trust",
    title: "Trust Center",
    sectionTitle: "Trust Center",
    sectionHref: "/app/trust",
    phaseTag: "Phase 06 — Policy Enforcement & ENSv2 Attestation",
    description:
      "Review deterministic authorization limits, signer custody boundaries, and external evidence trust gates.",
    layout: "management",
  },
  "/app/settings": {
    path: "/app/settings",
    title: "Workspace Settings",
    sectionTitle: "Settings",
    sectionHref: "/app/settings",
    phaseTag: "Phase 03.01 / 06 — Workspace Configuration",
    description:
      "Manage workspace metadata, environment bindings, and spending guardrails configured during onboarding.",
    layout: "management",
  },
} as const satisfies Record<string, AppRouteMetadata>;

export type AppRoutePath = keyof typeof APP_ROUTES;

export function isNavItemActive(pathname: string, href: string): boolean {
  if (!href.startsWith("/app")) return false;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function getRouteMetadata(pathname: string): AppRouteMetadata {
  const normalized = pathname.replace(/\/$/, "") || "/app/overview";
  if (normalized in APP_ROUTES) {
    return APP_ROUTES[normalized as AppRoutePath];
  }
  const matchedPrefix = (Object.keys(APP_ROUTES) as AppRoutePath[]).find(
    (key) => normalized.startsWith(`${key}/`)
  );
  return matchedPrefix ? APP_ROUTES[matchedPrefix] : APP_ROUTES["/app/overview"];
}
