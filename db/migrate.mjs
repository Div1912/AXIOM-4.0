import fs from "node:fs";
import path from "node:path";

const DIR = path.join(import.meta.dirname, "migrations");
const LOCK_ID = 4402;

/** Applies pending forward-only migrations, each in its own transaction. Never drops or resets data. */
export async function migrate(client) {
  await client.query("select pg_advisory_lock($1)", [LOCK_ID]);
  try {
    await client.query(
      "create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())"
    );
    const done = new Set((await client.query("select version from schema_migrations")).rows.map((r) => r.version));
    const pending = fs.readdirSync(DIR).filter((f) => f.endsWith(".sql") && !done.has(f)).sort();
    for (const file of pending) {
      await client.query("begin");
      try {
        await client.query(fs.readFileSync(path.join(DIR, file), "utf8"));
        await client.query("insert into schema_migrations (version) values ($1)", [file]);
        await client.query("commit");
      } catch (err) {
        await client.query("rollback");
        throw new Error(`Migration ${file} failed: ${err.message}`);
      }
    }
    return pending;
  } finally {
    await client.query("select pg_advisory_unlock($1)", [LOCK_ID]);
  }
}

if (process.argv[1] === import.meta.filename) {
  // Schema-owner credentials (direct connection or session pooler), never the restricted runtime DATABASE_URL.
  const { DATABASE_MIGRATION_URL: url, DATABASE_CA_CERT: ca } = process.env;
  if (!url) throw new Error("DATABASE_MIGRATION_URL is not set.");
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url, ssl: { ca: ca?.replace(/\\n/g, "\n"), rejectUnauthorized: true } });
  await client.connect();
  try {
    const applied = await migrate(client);
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Schema is up to date.");
  } finally {
    await client.end();
  }
}
