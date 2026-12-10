import { NextRequest } from "next/server";
import { getDb } from "@/server/db";
import { json, route } from "@/server/auth";

export const GET = route(async (_req: NextRequest) => {
  const db = await getDb();
  const sample = (await db.query<{ ok: number }>("SELECT 1::int AS ok"))[0]?.ok;
  const queued = (await db.query<{ count: number }>("SELECT count(*)::int AS count FROM print_jobs WHERE status='queued'"))[0]?.count ?? 0;
  const failed = (await db.query<{ count: number }>("SELECT count(*)::int AS count FROM print_jobs WHERE status='failed'"))[0]?.count ?? 0;
  return json({
    ok: sample === 1,
    database: "reachable",
    printJobs: { queued: Number(queued), failed: Number(failed) },
    at: new Date().toISOString(),
  });
});
