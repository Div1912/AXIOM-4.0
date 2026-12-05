import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../../db/migrate.mjs";

export const MIGRATIONS = readdirSync(new URL("../../db/migrations", import.meta.url)).filter((f) => f.endsWith(".sql")).sort();

// PGlite is a single in-process Postgres connection. connect() hands out exclusive access like a pool client and
// runs as the restricted axiom_app role, so store calls are subject to grants and RLS. sql() is the schema owner.
export async function testDb() {
  const pg = new PGlite();
  const run = (text, params) => (params ? pg.query(text, params) : pg.exec(text).then((r) => r.at(-1) ?? { rows: [] }));
  let queue = Promise.resolve();
  const db = {
    query: run,
    connect: async () => {
      let unlock;
      const previous = queue;
      queue = new Promise((resolve) => (unlock = resolve));
      await previous;
      await pg.exec("set role axiom_app");
      return { query: run, release: () => pg.exec("reset role").then(unlock) };
    },
  };
  assert.deepEqual(await migrate(db), MIGRATIONS);
  return { db, sql: run };
}

/** Runs one statement as the restricted runtime role for userId, then rolls back. */
export async function asApp(db, userId, text, params = []) {
  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('axiom.user_id', $1, true)", [userId ?? ""]);
    return (await client.query(text, params)).rows;
  } finally {
    await client.query("rollback");
    await client.release();
  }
}

export const sqlState = (code) => (err) => err.code === code;
