import { NextRequest } from "next/server";
import { z } from "zod";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { gradeExam } from "@/server/receipt";

const Body = z.object({
  layoutId: z.string().min(1).max(64),
  answerKey: z.string().min(1).max(100).regex(/^[A-F]+$/),
});

export const POST = route(async (req: NextRequest) => {
  const u = await requireRole(req, ["control"]);
  if (!u.exam_id) return json({ error: "exam_not_assigned" }, 403);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const result = await db.tx(async (q) => {
    const layout = (await q.query(
      `SELECT l.id, l.question_count, l.choice_count, l.answer_key, e.status
         FROM sheet_layouts l JOIN exams e ON e.id=l.exam_id
        WHERE l.id=$1 AND l.exam_id=$2 FOR UPDATE`,
      [parsed.data.layoutId, u.exam_id],
    ))[0];
    if (!layout) return { error: "layout_not_found" as const };
    if (layout.status === "approved") return { error: "exam_approved" as const };
    if (parsed.data.answerKey.length !== Number(layout.question_count)) return { error: "wrong_answer_count" as const };
    if ([...parsed.data.answerKey].some((answer) => "ABCDEF".indexOf(answer) >= Number(layout.choice_count))) {
      return { error: "bad_answer_choice" as const };
    }
    if (layout.answer_key) {
      if (layout.answer_key !== parsed.data.answerKey) return { error: "key_already_set" as const };
      return { alreadySet: true, graded: 0 };
    }
    await q.query(
      "UPDATE sheet_layouts SET answer_key=$2, key_set_by=$3, key_set_at=now() WHERE id=$1",
      [layout.id, parsed.data.answerKey, u.id],
    );
    const graded = await gradeExam(q, u.exam_id!, u.id, String(layout.id));
    return { alreadySet: false, graded: graded.ok ? graded.graded : 0 };
  });
  if ("error" in result) {
    const status = result.error === "layout_not_found" ? 404 : result.error === "key_already_set" ? 409 : 400;
    return json({ error: result.error }, status);
  }
  return json({ ok: true, alreadySet: result.alreadySet, graded: result.graded });
});
