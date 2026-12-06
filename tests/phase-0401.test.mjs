import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { loadSource, REPO_ROOT } from "./helpers/test-env.mjs";

const { readServerConfig } = await loadSource("src/lib/server/config.ts");
const api = await loadSource("src/lib/server/api.ts");

test("server config runs with no environment and defaults to testnet", () => {
  const config = readServerConfig({});
  assert.equal(config.environment, "testnet");
  assert.equal(config.hedera.network, "testnet");
  assert.equal(config.hedera.evmChainId, 296);
  assert.equal(config.unichain.chainId, 1301);
  assert.equal(config.agent.provider, "groq");
  assert.equal(config.agent.model, "openai/gpt-oss-120b");
  assert.equal(config.database.url, undefined);
  assert.deepEqual(config.issues, []);
});

test("invalid values are reported by name, never fall back to mainnet, and are not echoed", () => {
  const config = readServerConfig({
    AXIOM_ENVIRONMENT: "mainet",
    DATABASE_URL: "not a url secret-value",
    HCS_TOPIC_ID: "topic-1",
    NEXT_PUBLIC_SUPABASE_URL: "supabase-project",
  });
  assert.equal(config.environment, "testnet");
  assert.equal(config.database.url, undefined);
  assert.equal(config.hedera.hcsTopicId, undefined);
  assert.equal(config.auth.url, undefined);
  assert.equal(config.issues.length, 4);
  assert.equal(config.issues.join(" ").includes("secret-value"), false);
});

test("mainnet selects mainnet networks only when explicit", () => {
  const config = readServerConfig({
    AXIOM_ENVIRONMENT: "mainnet",
    HCS_TOPIC_ID: "0.0.1234",
    DATABASE_URL: "postgres://user:pw@host:5432/axiom",
  });
  assert.deepEqual(config.issues, []);
  assert.ok(config.database.url);
  assert.equal(config.hedera.network, "mainnet");
  assert.equal(config.hedera.evmChainId, 295);
  assert.equal(config.unichain.chainId, 130);
  assert.equal(config.hedera.hcsTopicId, "0.0.1234");
});

test("api helpers return consistent envelopes and sanitize unexpected errors", async () => {
  const okRes = api.ok({ value: 1 });
  assert.deepEqual(await okRes.json(), { data: { value: 1 } });
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");

  const failRes = api.fail("unavailable", "Disabled.");
  assert.equal(failRes.status, 503);
  assert.deepEqual(await failRes.json(), { error: { code: "unavailable", message: "Disabled." } });

  const original = console.error;
  console.error = () => {};
  try {
    const handler = api.route(async () => {
      throw new Error("https://rpc.example/secret-key failed");
    });
    const res = await handler(new Request("http://localhost/api/x"));
    assert.equal(res.status, 500);
    assert.equal(JSON.stringify(await res.json()).includes("secret-key"), false);
  } finally {
    console.error = original;
  }
});

test("server modules are server-only and secrets are never public env vars", () => {
  for (const file of ["config", "api", "db", "store", "auth"].map((f) => `src/lib/server/${f}.ts`)) {
    assert.ok(fs.readFileSync(path.join(REPO_ROOT, file), "utf8").startsWith('import "server-only";'));
  }
  const example = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
  // The Supabase publishable key is public by design; every other key-like name must stay server-only.
  assert.equal(/NEXT_PUBLIC_\w*(SECRET|SERVICE_ROLE|PRIVATE|DATABASE|(?<!PUBLISHABLE_)KEY)/.test(example), false);
});
