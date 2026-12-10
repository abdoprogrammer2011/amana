import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { json, requireRole, route } from "@/server/auth";
import { getDb, type Row } from "@/server/db";
import { requireCommitteeScope, requireExamScope } from "@/server/scopes";
import { auditPrint } from "@/server/print-jobs";

const CreateBody = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("committee_pdf"),
    requestId: z.string().uuid(),
    examId: z.string().min(1).max(64),
    committeeIds: z.array(z.string().min(1).max(64)).min(1).max(200),
  }),
  z.object({
    kind: z.literal("venue_zip"),
    requestId: z.string().uuid(),
    examId: z.string().min(1).max(64),
    venueNodeId: z.string().min(1).max(64),
  }),
]);

export const GET = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const examId = req.nextUrl.searchParams.get("examId");
  if (!examId) return json({ error: "exam_required" }, 400);
  const db = await getDb();
  await requireExamScope(db, user, examId);
  const page = z.coerce.number().int().min(1).default(1).parse(req.nextUrl.searchParams.get("page") ?? "1");
  const pageSize = z.coerce.number().int().min(10).max(100).default(25).parse(req.nextUrl.searchParams.get("pageSize") ?? "25");
  const jobs = await db.query<Row>(
    `SELECT j.id,j.request_id,j.exam_id,j.committee_id,j.venue_node_id,j.kind,j.status,j.progress,
            j.total_items,j.completed_items,j.error,j.requested_by,j.created_at,j.started_at,j.completed_at,j.updated_at,
            c.name AS committee_name,a.filename,a.mime_type,a.size_bytes
       FROM print_jobs j
       LEFT JOIN committees c ON c.id=j.committee_id
       LEFT JOIN print_artifacts a ON a.job_id=j.id
      WHERE j.exam_id=$1
      ORDER BY j.created_at DESC
      LIMIT $2 OFFSET $3`,
    [examId, pageSize, (page - 1) * pageSize],
  );
  const total = (await db.query<Row>("SELECT count(*)::int AS count FROM print_jobs WHERE exam_id=$1", [examId]))[0].count;
  return json({ jobs, page, pageSize, pageCount: Math.ceil(Number(total) / pageSize) });
});

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const parsed = CreateBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const create = parsed.data;
  const db = await getDb();
  await requireExamScope(db, user, create.examId);
  const created: Row[] = [];

  if (create.kind === "committee_pdf") {
    for (const committeeId of [...new Set(create.committeeIds)]) {
      await requireCommitteeScope(db, user, committeeId);
      const prior = (await db.query<Row>(
        "SELECT id,status,error FROM print_jobs WHERE request_id=$1",
        [`${create.requestId}:${committeeId}`],
      ))[0];
      if (prior) { created.push(prior); continue; }

      const jobId = randomUUID();
      await db.tx(async (tx) => {
        await tx.query(
          `INSERT INTO print_jobs(id,request_id,exam_id,committee_id,kind,status,total_items,requested_by)
           VALUES($1,$2,$3,$4,'committee_pdf','queued',1,$5)`,
          [jobId, `${create.requestId}:${committeeId}`, create.examId, committeeId, user.id],
        );
        await auditPrint(tx, {
          actorId: user.id,
          actorRole: user.role,
          action: "print_job_created",
          scope: "committee",
          examId: create.examId,
          committeeId,
          details: { kind: "committee_pdf", requestId: create.requestId, jobId },
        });
      });
      created.push((await db.query<Row>("SELECT * FROM print_jobs WHERE id=$1", [jobId]))[0]);
    }
  } else {
    const prior = (await db.query<Row>(
      "SELECT id,status,error FROM print_jobs WHERE request_id=$1",
      [create.requestId],
    ))[0];
    if (prior) created.push(prior);
    else {
      const venue = (await db.query<Row>(
        "SELECT id,node_type FROM org_nodes WHERE id=$1",
        [create.venueNodeId],
      ))[0];
      if (!venue || venue.node_type !== "exam_venue") return json({ error: "invalid_venue" }, 400);
      await requireCommitteeScope(db, user, create.venueNodeId);

      const jobId = randomUUID();
      await db.tx(async (tx) => {
        await tx.query(
          `INSERT INTO print_jobs(id,request_id,exam_id,venue_node_id,kind,status,total_items,requested_by)
           VALUES($1,$2,$3,$4,'venue_zip','queued',0,$5)`,
          [jobId, create.requestId, create.examId, create.venueNodeId, user.id],
        );
        await auditPrint(tx, {
          actorId: user.id,
          actorRole: user.role,
          action: "print_job_created",
          scope: "venue",
          examId: create.examId,
          details: { kind: "venue_zip", requestId: create.requestId, venueNodeId: create.venueNodeId, jobId },
        });
      });
      created.push((await db.query<Row>("SELECT * FROM print_jobs WHERE id=$1", [jobId]))[0]);
    }
  }

  return json({ jobs: created }, created.length ? 201 : 200);
});
