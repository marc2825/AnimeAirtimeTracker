import { appendFileSync } from "node:fs";
import { local, withDatabase } from "./postgres";

// Invoked only after the scheduled update was published. A delayed daily event may
// still arrive, so leave a six-hour grace period before doing any extra work.
const source = new URL(local(process.env.DATABASE_URL));
const due = await withDatabase(source.href, async client => {
  const { rows } = await client.query(`SELECT NOT EXISTS (
    SELECT 1 FROM "ImportRun" WHERE command='recent' AND status='SUCCEEDED'
      AND "finishedAt" >= now() - interval '30 hours'
  ) AS due`);
  if (rows[0].due) await client.query("CREATE DATABASE verify_recent_test");
  return rows[0].due;
});
if (due) {
  source.pathname = "/verify_recent_test";
  appendFileSync(process.env.GITHUB_ENV!, "VERIFY_DATABASE_URL=" + source.href + "\n");
  appendFileSync(process.env.GITHUB_OUTPUT!, "due=true\n");
}
