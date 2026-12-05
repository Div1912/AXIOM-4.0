import { spawn } from "node:child_process";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const nextBin = path.join(repoRoot, "node_modules/next/dist/bin/next");
const port = Number(process.env.SMOKE_PORT || 3199);
const baseUrl = `http://127.0.0.1:${port}`;

const ROUTES = [
  "/",
  "/docs",
  "/app",
  "/app/overview",
  "/app/onboarding",
  "/app/intelligence",
  "/app/intelligence/objectives",
  "/app/intelligence/objectives/new",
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServerReady(serverProc) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (serverProc.exitCode !== null) {
      throw new Error(`next start exited early with code ${serverProc.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(2000) });
      if (res.status === 200) return;
    } catch {
      await sleep(300);
    }
  }
  throw new Error(`Timed out waiting for Next server at ${baseUrl}`);
}

const serverProc = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
  cwd: repoRoot,
  stdio: ["ignore", "pipe", "pipe"],
});

let logs = "";
serverProc.stdout.on("data", (chunk) => {
  logs += chunk.toString();
});
serverProc.stderr.on("data", (chunk) => {
  logs += chunk.toString();
});

try {
  await waitForServerReady(serverProc);
  for (const route of ROUTES) {
    const res = await fetch(`${baseUrl}${route}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (res.status !== 200) {
      throw new Error(`Route ${route} returned HTTP ${res.status}`);
    }
    const html = await res.text();
    if (
      route === "/app/intelligence/evidence" &&
      html.includes("scheduled module placeholder")
    ) {
      throw new Error("/app/intelligence/evidence rendered placeholder text");
    }
    console.log(`200 ${route} (${html.length} bytes)`);
  }
  const health = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(15000) });
  const body = await health.json();
  if (health.status !== 200 || body.data?.status !== "ok" || !body.data.integrations) {
    throw new Error(`/api/health returned HTTP ${health.status}`);
  }
  if (!health.headers.get("cache-control")?.includes("no-store")) {
    throw new Error("/api/health must not be cached");
  }
  console.log(`200 /api/health ${JSON.stringify(body.data.integrations)}`);
  console.log(`SMOKE_OK: ${ROUTES.length} routes and /api/health returned HTTP 200.`);
} catch (err) {
  console.error(logs);
  throw err;
} finally {
  if (serverProc.exitCode === null) {
    serverProc.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => serverProc.once("exit", resolve)),
      sleep(3000).then(() => {
        if (serverProc.exitCode === null) serverProc.kill("SIGKILL");
      }),
    ]);
  }
}
