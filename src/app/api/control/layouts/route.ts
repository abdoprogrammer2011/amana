import { NextRequest } from "next/server";
import { json, requireRole, route } from "@/server/auth";
import { getDb, type Row } from "@/server/db";

export const GET = route(async (req: NextRequest) => {
  const u = await requireRole(req, ["control"]);
  if (!u.exam_id) return json({ error: "exam_not_assigned" }, 403);
  const db = await getDb();
  const layouts = await db.query<Row>(
    `SELECT id, subject, exam_round, exam_year, question_count, choice_style, choice_count, true_false,
            answer_columns, essay_count, essay_lines, demo_watermark, manifest, answer_key
       FROM sheet_layouts WHERE exam_id=$1 ORDER BY created_at DESC`,
    [u.exam_id],
  );
  return json({
    examId: u.exam_id,
    layouts: layouts.map((l) => ({
      id: String(l.id),
      subject: String(l.subject),
      examRound: String(l.exam_round ?? "الدور الأول"),
      examYear: Number(l.exam_year ?? 2026),
      questionCount: Number(l.question_count),
      choiceStyle: l.choice_style,
      choiceCount: Number(l.choice_count ?? 4),
      trueFalse: Boolean(l.true_false ?? false),
      columns: Number(l.answer_columns ?? 2),
      essayCount: Number(l.essay_count),
      essayLines: Number(l.essay_lines),
      demoWatermark: Boolean(l.demo_watermark ?? false),
      manifest: typeof l.manifest === "string" ? JSON.parse(l.manifest) : l.manifest ?? undefined,
      answerKey: l.answer_key as string | null,
    })),
  });
});
