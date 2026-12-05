import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { REPO_ROOT } from "./helpers/test-env.mjs";

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

test("phase 03.13 globals tokens, shared state panels, evidence route wiring, and EVM recovery", () => {
  const globalsCss = readRepoFile("src/app/globals.css");
  assert.ok(globalsCss.includes("--axiom-success:"));
  assert.ok(globalsCss.includes("--axiom-success-dim:"));

  const statePanels = readRepoFile("src/components/ui/StatePanels.tsx");
  assert.ok(statePanels.includes("export function CompactLoadingSkeleton"));
  assert.ok(statePanels.includes("export function CompactEmptyState"));
  assert.ok(statePanels.includes("export function CompactErrorBanner"));

  const evidencePage = readRepoFile("src/app/app/(shell)/intelligence/evidence/page.tsx");
  assert.ok(evidencePage.includes("TrustCenterView"));
  assert.equal(evidencePage.includes("ApplicationSectionView"), false);

  const header = readRepoFile("src/components/app-shell/ApplicationHeader.tsx");
  assert.ok(header.includes("switchEvmToUnichain"));
  assert.ok(header.includes("Switch Network"));
});
