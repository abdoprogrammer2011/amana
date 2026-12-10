import { NextRequest } from "next/server";
import { requireRole, route } from "@/server/auth";
import { getDb, type Row } from "@/server/db";
import { requireCommitteeScope, requireExamScope } from "@/server/scopes";

export const GET = route(async (req: NextRequest, { params }: { params: Promise<{ jobId: string }> }) => {
  const user = await requireRole(req, ["admin"]);
  const { jobId } = await params;
  const db = await getDb();
  const job = (await db.query<Row>("SELECT * FROM print_jobs WHERE id=$1", [jobId]))[0];
  if (!job) return new Response("job_not_found", { status: 404 });
  await requireExamScope(db, user, String(job.exam_id));
  if (job.committee_id) await requireCommitteeScope(db, user, String(job.committee_id));
  if (job.status !== "completed") return new Response("job_not_completed", { status: 409 });
  const artifact = (await db.query<Row>(
    "SELECT filename,mime_type,data,size_bytes FROM print_artifacts WHERE job_id=$1",
    [jobId],
  ))[0];
  if (!artifact) return new Response("artifact_not_found", { status: 404 });
  const data = artifact.data instanceof Uint8Array
    ? artifact.data
    : Buffer.from(artifact.data);
  return new Response(data, {
    headers: {
      "content-type": String(artifact.mime_type),
      "content-disposition": `attachment; filename="${String(artifact.filename).replace(/"/g, "")}"`,
      "content-length": String(artifact.size_bytes),
    },
  });
});
