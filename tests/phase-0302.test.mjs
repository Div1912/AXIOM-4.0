import assert from "node:assert/strict";
import test from "node:test";
import { installMockBrowserGlobals, loadSource } from "./helpers/test-env.mjs";

installMockBrowserGlobals();
const nav = await loadSource("src/lib/app-navigation.ts");
const storage = await loadSource("src/lib/workspace-storage.ts");

test("phase 03.02 sidebar groups, nested highlighting, routes, and workspace switching", () => {
  assert.equal(nav.SIDEBAR_GROUPS.length, 3);
  assert.deepEqual(
    nav.SIDEBAR_GROUPS.map((g) => g.label),
    ["Workspace", "Management", "Resources"]
  );
  assert.equal(nav.GITHUB_REPOSITORY_URL, "https://github.com/Div1912/AXIOM-4.0");

  assert.equal(nav.isNavItemActive("/app/intelligence/digital-twin", "/app/intelligence"), true);
  assert.equal(nav.isNavItemActive("/app/intelligence/evidence", "/app/intelligence"), true);
  assert.equal(nav.isNavItemActive("/app/treasury/wallets", "/app/treasury"), true);
  assert.equal(nav.isNavItemActive("/app/activity/audit", "/app/activity"), true);
  assert.equal(nav.isNavItemActive("/app/intelligence", "/app/treasury"), false);
  assert.equal(nav.isNavItemActive("/app/overview", "/docs"), false);

  const expectedRoutes = [
    "/app/overview",
    "/app/intelligence",
    "/app/intelligence/objectives",
    "/app/intelligence/strategies",
    "/app/intelligence/digital-twin",
    "/app/intelligence/evidence",
    "/app/treasury",
    "/app/treasury/assets",
    "/app/treasury/wallets",
    "/app/treasury/obligations",
    "/app/activity",
    "/app/activity/transactions",
    "/app/activity/execution",
    "/app/activity/audit",
    "/app/trust",
    "/app/settings",
  ];
  for (const route of expectedRoutes) {
    assert.ok(route in nav.APP_ROUTES, `Missing route ${route}`);
    assert.equal(nav.getRouteMetadata(route).path, route);
  }
  assert.equal(nav.SECTION_TABS.intelligence.length, 5);
  assert.equal(nav.SECTION_TABS.treasury.length, 4);
  assert.equal(nav.SECTION_TABS.activity.length, 4);

  storage.clearActiveWorkspace();
  assert.deepEqual(storage.getWorkspacesSnapshot(), []);
  assert.equal(storage.getActiveWorkspaceSnapshot(), null);

  const wsDemo = {
    id: "ws_demo",
    name: "Demo Treasury",
    environment: "testnet",
    settlementNetwork: "hedera",
    settlementAccountId: "0.0.4829100",
    defaultSettlementAsset: "USDC",
    displayCurrency: "USD",
    mode: "demo",
    policy: storage.DEFAULT_FINANCIAL_POLICY,
    completedOnboarding: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  storage.upsertWorkspace(wsDemo);
  storage.upsertWorkspace({
    ...wsDemo,
    id: "ws_live",
    name: "Mainnet Treasury",
    environment: "mainnet",
    settlementAccountId: "0.0.1234567",
    mode: "wallet",
  });
  assert.equal(storage.getWorkspacesSnapshot().length, 2);
  assert.equal(storage.getActiveWorkspaceSnapshot()?.id, "ws_live");

  const switched = storage.setActiveWorkspaceId("ws_demo");
  assert.equal(switched?.id, "ws_demo");
  assert.equal(storage.getActiveWorkspaceSnapshot()?.mode, "demo");
  assert.equal(storage.setActiveWorkspaceId("nonexistent"), null);
});
