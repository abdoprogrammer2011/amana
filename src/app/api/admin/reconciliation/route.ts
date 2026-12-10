import { NextRequest } from "next/server";
import { z } from "zod";
import { HttpError, isGlobalAdmin, json, requireRole, route } from "@/server/auth";
import { getDb, type Row } from "@/server/db";
import { requireCommitteeScope, requireExamScope } from "@/server/scopes";
import { getCommitteeReconciliation, recordDistribution } from "@/server/reconciliation";

const PageSize = z.coerce.number().int().min(10).max(100).default(25);
const Update = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("distribute"),
    requestId: z.string().uuid(),
    examId: z.string().min(1).max(64),
    committeeId: z.string().min(1).max(64),
    quantity: z.number().int().min(1).max(10000),
  }),
  z.object({
    action: z.literal("set_deadline"),
    examId: z.string().min(1).max(64),
    deadline: z.string().datetime().nullable(),
  }),
]);
const PageNumber = z.coerce.number().int().min(1).default(1);

export const GET = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const examId = req.nextUrl.searchParams.get("examId") ?? "";
  const parsedPage = PageNumber.safeParse(req.nextUrl.searchParams.get("page") ?? "1");
  const parsedPageSize = PageSize.safeParse(req.nextUrl.searchParams.get("pageSize") ?? "25");
  if (!parsedPage.success || !parsedPageSize.success) return json({ error: "bad_pagination" }, 400);
  const page = parsedPage.data;
  const pageSize = parsedPageSize.data;
  if (!examId) return json({ error: "exam_required" }, 400);

  const db = await getDb();
  await requireExamScope(db, user, examId);
  const exam = (await db.query<Row>(
    "SELECT id,name,status,submission_deadline FROM exams WHERE id=$1",
    [examId],
  ))[0];
  if (!exam) return json({ error: "exam_not_found" }, 404);
  const { total, committees, pageCount } = await getCommitteeReconciliation(
    db,
    examId,
    exam.submission_deadline ? String(exam.submission_deadline) : null,
    page,
    pageSize,
  );
  return json({
    exam: { id: exam.id, name: exam.name, status: exam.status, submissionDeadline: exam.submission_deadline },
    totals: total,
    committees,
    page,
    pageSize,
    pageCount,
    at: new Date().toISOString(),
  });
});

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const parsed = Update.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const update = parsed.data;
  const db = await getDb();
  await requireExamScope(db, user, update.examId);
  const exam = (await db.query<Row>("SELECT id,status FROM exams WHERE id=$1", [update.examId]))[0];
  if (!exam) return json({ error: "exam_not_found" }, 404);
  if (exam.status === "approved") throw new HttpError(409, "exam_approved");

  if (update.action === "set_deadline") {
    if (!isGlobalAdmin(user)) throw new HttpError(403, "global_admin_required");
    await db.query(
      "UPDATE exams SET submission_deadline=$2 WHERE id=$1",
      [update.examId, update.deadline],
    );
    return json({ submissionDeadline: update.deadline });
  }

  await requireCommitteeScope(db, user, update.committeeId);
  const result = await db.tx((tx) => recordDistribution(tx, {
    requestId: update.requestId,
    examId: update.examId,
    committeeId: update.committeeId,
    quantity: update.quantity,
    actorId: user.id,
  }));
  return json(result, result.alreadyRecorded ? 200 : 201);
});
