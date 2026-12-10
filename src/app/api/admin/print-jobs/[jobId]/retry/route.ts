import { NextRequest } from "next/server";
import { json, requireRole, route } from "@/server/auth";
import { getDb, type Row } from "@/server/db";
import { requireCommitteeScope, requireExamScope } from "@/server/scopes";
import { auditPrint, processPrintJob } from "@/server/print-jobs";

export const POST = route(async (req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) => {
  const user = await requireRole(req, ["admin"]);
  const { jobId } = await params;
  const db = await getDb();
  const job = (await db.query<Row>("SELECT * FROM print_jobs WHERE id=$1", [jobId]))[0];
  if (!job) return json({ error: "job_not_found" }, 404);
  await requireExamScope(db, user, String(job.exam_id));
  if (job.committee_id) await requireCommitteeScope(db, user, String(job.committee_id));
  if (job.status !== "failed") return json({ error: "retry_requires_failed_job" }, 409);

  await db.tx(async (tx) => {
    await tx.query(
      "UPDATE print_jobs SET status='queued',progress=0,error=NULL,started_at=NULL,completed_at=NULL,updated_at=now() WHERE id=$1",
      [jobId],
    );
    await auditPrint(tx, {
      actorId: user.id,
      actorRole: user.role,
      action: "print_job_retried",
      scope: job.committee_id ? "committee" : "venue",
      examId: String(job.exam_id),
      committeeId: job.committee_id ? String(job.committee_id) : null,
      details: { jobId },
    });
    await processPrintJob(tx, { ...job, status: "queued", progress: 0, error: null });
  });
  const retried = (await db.query<Row>("SELECT * FROM print_jobs WHERE id=$1", [jobId]))[0];
  return json({ job: retried });
});
