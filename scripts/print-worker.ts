import { getPrivilegedDb, type Row } from "../src/server/db";
import { processPrintJob } from "../src/server/print-jobs";

const intervalMs = Number(process.env.PRINT_WORKER_INTERVAL_MS ?? "3000");
if (!Number.isFinite(intervalMs) || intervalMs < 250) throw new Error("PRINT_WORKER_INTERVAL_MS must be >=250");

async function tick() {
  const db = await getPrivilegedDb();
  const jobs = await db.query<Row>(
    `SELECT * FROM print_jobs
      WHERE status='queued'
         OR (status='running' AND updated_at < now()-interval '15 minutes')
      ORDER BY created_at
      LIMIT 10`,
  );
  for (const job of jobs) {
    await db.tx((tx) => processPrintJob(tx, {
      ...job,
      status: job.status === "running" ? "queued" : job.status,
      error: null,
    }));
  }
  if (jobs.length) console.log(`[print-worker] processed ${jobs.length} job(s)`);
}

let stopping = false;
async function main() {
  console.log(`[print-worker] started; interval=${intervalMs}ms`);
  while (!stopping) {
    try {
      await tick();
    } catch (error) {
      console.error("[print-worker] tick failed:", error);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });
void main();
