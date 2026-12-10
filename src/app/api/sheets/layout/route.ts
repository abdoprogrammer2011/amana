import { NextRequest } from "next/server";
import { isGlobalAdmin, json, requireRole, route } from "@/server/auth";
import { getDb, type Row } from "@/server/db";
import { canAccessExam } from "@/server/scopes";
import { getBundledPublicKeys, verifyPayload } from "@/lib/crypto/sign";
import type { ChoiceStyle } from "@/config/sheet";

export const GET = route(async (req: NextRequest) => {
  const u = await requireRole(req, ["observer", "committee_head", "control", "grader", "admin"]);
  const payload = req.nextUrl.searchParams.get("payload") ?? "";
  const publicKeys = getBundledPublicKeys();
  if (!Object.keys(publicKeys).length) throw new Error("No public QR verification keys are configured");
  const verified = await verifyPayload(payload, publicKeys);
  if (!verified.valid) return json({ error: "invalid_payload" }, 400);
  const db = await getDb();
  const row = (await db.query<Row>(
    `SELECT l.id, l.subject, l.exam_round, l.exam_year, l.question_count, l.choice_style,
            l.choice_count, l.true_false, l.answer_columns, l.essay_count, l.essay_lines,
            l.demo_watermark, l.manifest, s.exam_id
       FROM sheets s JOIN sheet_layouts l ON l.id=s.layout_id
      WHERE s.serial=$1`,
    [verified.serial],
  ))[0];
  if (!row) return json({ error: "unknown_serial" }, 404);
  if (!isGlobalAdmin(u) && u.exam_id !== row.exam_id && !(await canAccessExam(db, u, String(row.exam_id)))) {
    return json({ error: "forbidden" }, 403);
  }
  if (verified.layoutId && verified.layoutId !== row.id) return json({ error: "layout_mismatch" }, 409);
  return json({
    layout: {
      id: String(row.id),
      subject: String(row.subject),
      examRound: String(row.exam_round ?? "الدور الأول"),
      examYear: Number(row.exam_year ?? 2026),
      questionCount: Number(row.question_count),
      choiceStyle: row.choice_style as ChoiceStyle,
      choiceCount: Number(row.choice_count ?? 4),
      trueFalse: Boolean(row.true_false ?? false),
      columns: Number(row.answer_columns ?? 2),
      essayCount: Number(row.essay_count),
      essayLines: Number(row.essay_lines),
      demoWatermark: Boolean(row.demo_watermark ?? false),
      manifest: typeof row.manifest === "string" ? JSON.parse(row.manifest) : row.manifest ?? undefined,
    },
  });
});
