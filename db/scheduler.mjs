// Configures the Supabase Cron background sweep. Secret values go to Vault through bound parameters (never into job
// text, migrations or logs). Usage: npm run db:scheduler -- enable | disable | status
const { DATABASE_MIGRATION_URL: url, DATABASE_CA_CERT: ca, CRON_SECRET: secret, AXIOM_APP_URL: appUrl } = process.env;
const schedule = process.env.AXIOM_SWEEP_SCHEDULE || "* * * * *";
const action = process.argv[2] ?? "status";
if (!url) throw new Error("DATABASE_MIGRATION_URL is not set.");
const { default: pg } = await import("pg");
const client = new pg.Client({ connectionString: url, ssl: { ca: ca?.replace(/\n/g, "\n"), rejectUnauthorized: true } });

const upsertSecret = async (name, value) => {
  const { rows } = await client.query("select id from vault.secrets where name = $1", [name]);
  await (rows[0]
    ? client.query("select vault.update_secret($1, $2)", [rows[0].id, value])
    : client.query("select vault.create_secret($1, $2, 'AXIOM background sweep')", [value, name]));
};

await client.connect();
try {
  if (action === "enable") {
    if (!secret || secret.length < 32) throw new Error("CRON_SECRET (32+ characters) is required.");
    if (appUrl && !/^https:\/\/[^/\s]+/.test(appUrl)) throw new Error("AXIOM_APP_URL must be the deployed https origin.");
    if (!/^(\d{1,2} seconds|[\d*/,-]+( [\d*/,-]+){4})$/.test(schedule)) throw new Error("AXIOM_SWEEP_SCHEDULE must be a cron expression or 'N seconds'.");
    await upsertSecret("axiom_cron_secret", secret);
    if (appUrl) await upsertSecret("axiom_app_url", appUrl);
    else console.warn("AXIOM_APP_URL is not set: dispatches record 'Scheduler secrets are not configured.' until it is.");
    await client.query("select cron.schedule('axiom-sweep', $1, 'select axiom_private.dispatch_sweep()')", [schedule]);
    // pg_cron keeps run history forever; prune it daily.
    await client.query("select cron.schedule('axiom-sweep-history', '17 3 * * *', $1)",
      ["delete from cron.job_run_details where end_time < now() - interval '7 days'"]);
    console.log(`Scheduled axiom-sweep (${schedule}).`);
  } else if (action === "disable") {
    for (const job of ["axiom-sweep", "axiom-sweep-history"]) {
      await client.query("select cron.unschedule(jobname) from cron.job where jobname = $1", [job]);
    }
    console.log("Unscheduled axiom-sweep; Vault secrets are kept.");
  }
  const jobs = await client.query("select jobname, schedule, active from cron.job where jobname like 'axiom-%' order by jobname");
  const runs = await client.query(`select d.status, d.start_time, d.end_time, left(d.return_message, 120) as message from cron.job_run_details d
    join cron.job j on j.jobid = d.jobid where j.jobname = 'axiom-sweep' order by d.start_time desc limit 5`);
  const state = await client.query(`select last_dispatched_at, last_http_status, last_succeeded_at, last_duration_ms, tasks_processed, tasks_deferred,
    failures, overlaps_prevented, next_eligible_at, last_error from scheduler_state where name = 'sweep'`);
  console.log(JSON.stringify({ jobs: jobs.rows, recentRuns: runs.rows, sweep: state.rows[0] }, null, 2));
} finally {
  await client.end();
}
