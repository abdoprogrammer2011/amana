import { NextRequest } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { json, requireRole, route } from "@/server/auth";
import { getDb, type Row } from "@/server/db";
import { requireCommitteeScope, requireExamScope } from "@/server/scopes";
import { loadSigningKeyRing, makeVersionedPayload } from "@/lib/crypto/server-keys";
import { buildSheetsPdf } from "@/server/sheets-pdf";
import { allocateNationalSerial } from "@/server/serials";
import { buildLayoutManifest, SHEET, type ChoiceStyle, type SheetLayout } from "@/config/sheet";

const Body = z.object({
  examId: z.string().default("exam-demo"),
  committeeId: z.string().min(1).max(64),
  subject: z.string().trim().min(2).max(100),
  count: z.number().int().min(1).max(500),
  examRound: z.string().trim().min(1).max(40),
  examYear: z.number().int().min(2000).max(2100),
  questionCount: z.number().int().min(1).max(100),
  choiceStyle: z.enum(["latin", "arabic", "numeric"]),
  choiceCount: z.number().int().min(2).max(6),
  trueFalse: z.boolean(),
  columns: z.union([z.literal(2), z.literal(3), z.literal(4)]),
  essayCount: z.number().int().min(0).max(20),
  essayLines: z.number().int().min(1).max(12),
  demoWatermark: z.boolean(),
}).refine((body) => body.count * (body.essayCount + 1) <= 2000);

function layoutFromRow(r: Row): SheetLayout {
  const config = {
    subject: String(r.subject),
    examRound: String(r.exam_round ?? "الدور الأول"),
    examYear: Number(r.exam_year ?? 2026),
    questionCount: Number(r.question_count),
    choiceStyle: r.choice_style as ChoiceStyle,
    choiceCount: Number(r.choice_count ?? 4),
    trueFalse: Boolean(r.true_false ?? false),
    columns: Number(r.answer_columns ?? 2) as 2 | 3 | 4,
    essayCount: Number(r.essay_count),
    essayLines: Number(r.essay_lines),
    demoWatermark: Boolean(r.demo_watermark ?? false),
  };
  const id = String(r.id);
  const manifest = r.manifest
    ? typeof r.manifest === "string" ? JSON.parse(r.manifest) : r.manifest
    : buildLayoutManifest(config, id);
  return {
    ...config,
    id,
    manifest,
  };
}

function pdfResponse(pdf: Uint8Array, first?: string, last?: string) {
  const filename = first && last ? `amana-sheets-${first}-${last}.pdf` : "amana-sheets.pdf";
  return new Response(Buffer.from(pdf), {
    headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${filename}"` },
  });
}

/** Create a signed batch using an immutable layout record; every QR carries its layout id. */
export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "bad_request" }, 400);
  if ((b.data.trueFalse && b.data.choiceCount !== 2) || (!b.data.trueFalse && b.data.choiceCount < 3)) {
    return json({ error: "bad_request" }, 400);
  }
  const db = await getDb();
  await requireExamScope(db, user, b.data.examId);
  await requireCommitteeScope(db, user, b.data.committeeId);
  const exam = (await db.query("SELECT id, name, status FROM exams WHERE id=$1", [b.data.examId]))[0];
  if (!exam) return json({ error: "no_exam" }, 404);
  if (exam.status === "approved") return json({ error: "exam_approved" }, 409);
  const committee = (await db.query(
    "SELECT committee_id AS id FROM exam_committees WHERE committee_id=$1 AND exam_id=$2",
    [b.data.committeeId, b.data.examId],
  ))[0];
  if (!committee) return json({ error: "committee_not_found" }, 404);
  const signingKeys = loadSigningKeyRing();
  const issued = await db.tx(async (q) => {
    const lockedExam = (await q.query<Row>("SELECT id, status FROM exams WHERE id=$1 FOR UPDATE", [exam.id]))[0];
    if (lockedExam.status === "approved") return { error: "exam_approved" as const };
    let rows = await q.query<Row>(
      `SELECT id, subject, exam_round, exam_year, question_count, choice_style, choice_count,
              true_false, answer_columns, essay_count, essay_lines, demo_watermark, manifest
         FROM sheet_layouts
        WHERE exam_id=$1 AND subject=$2 AND exam_round=$3 AND exam_year=$4 AND question_count=$5
          AND choice_style=$6 AND choice_count=$7 AND true_false=$8 AND answer_columns=$9
          AND essay_count=$10 AND essay_lines=$11 AND demo_watermark=$12
          AND manifest->'qr'->>'size'=$13 AND manifest->'qr'->>'x'=$14 AND manifest->'qr'->>'y'=$15`,
      [exam.id, b.data.subject, b.data.examRound, b.data.examYear, b.data.questionCount, b.data.choiceStyle,
        b.data.choiceCount, b.data.trueFalse, b.data.columns, b.data.essayCount, b.data.essayLines, b.data.demoWatermark,
        String(SHEET.qr.size), String(SHEET.qr.x), String(SHEET.qr.y)],
    );
    if (!rows.length) {
      const id = randomUUID();
      const config = {
        subject: b.data.subject,
        examRound: b.data.examRound,
        examYear: b.data.examYear,
        questionCount: b.data.questionCount,
        choiceStyle: b.data.choiceStyle,
        choiceCount: b.data.choiceCount,
        trueFalse: b.data.trueFalse,
        columns: b.data.columns,
        essayCount: b.data.essayCount,
        essayLines: b.data.essayLines,
        demoWatermark: b.data.demoWatermark,
      };
      const manifest = buildLayoutManifest(config, id);
      rows = await q.query<Row>(
        `INSERT INTO sheet_layouts(
           id, exam_id, subject, exam_round, exam_year, question_count, choice_style, choice_count,
           true_false, answer_columns, essay_count, essay_lines, demo_watermark, manifest
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)
         RETURNING id, subject, exam_round, exam_year, question_count, choice_style, choice_count,
                   true_false, answer_columns, essay_count, essay_lines, demo_watermark, manifest`,
        [id, exam.id, config.subject, config.examRound, config.examYear, config.questionCount, config.choiceStyle,
          config.choiceCount, config.trueFalse, config.columns, config.essayCount, config.essayLines, config.demoWatermark,
          JSON.stringify(manifest)],
      );
    }
    const layout = layoutFromRow(rows[0]);
    const items: { serial: string; payload: string; essayPayloads: string[]; layout: SheetLayout }[] = [];
    for (let i = 1; i <= b.data.count; i++) {
      const serial = await allocateNationalSerial(q, exam.id, committee.id);
      await q.query(
        "INSERT INTO sheets(id, serial, exam_id, layout_id, committee_id) VALUES ($1,$2,$3,$4,$5)",
        [randomUUID(), serial, exam.id, layout.id, committee.id],
      );
      items.push({
        serial,
        payload: makeVersionedPayload(signingKeys.activePrivateKey, signingKeys.activeKeyId, serial, layout.id),
        essayPayloads: Array.from({ length: layout.essayCount }, (_, index) =>
          makeVersionedPayload(signingKeys.activePrivateKey, signingKeys.activeKeyId, serial, layout.id, { number: index + 1, total: layout.essayCount })),
        layout,
      });
    }
    return { items, layout };
  });
  if ("error" in issued) return json({ error: issued.error }, 409);
  const pdf = await buildSheetsPdf(issued.items, issued.layout.subject);
  return pdfResponse(pdf, issued.items[0].serial, issued.items[issued.items.length - 1].serial);
});

/** Reprint all issued sheets for an exam, preserving each sheet's original layout. */
export const GET = route(async (req: NextRequest) => {
  await requireRole(req, ["admin"]);
  const examId = req.nextUrl.searchParams.get("examId") ?? "exam-demo";
  const db = await getDb();
  const exam = (await db.query("SELECT id, name FROM exams WHERE id=$1", [examId]))[0];
  if (!exam) return json({ error: "no_exam" }, 404);
  const signingKeys = loadSigningKeyRing();
  const rows = await db.query<Row>(
    `SELECT s.serial, l.id AS layout_id, l.subject, l.exam_round, l.exam_year, l.question_count, l.choice_style,
            l.choice_count, l.true_false, l.answer_columns, l.essay_count, l.essay_lines, l.demo_watermark, l.manifest
       FROM sheets s JOIN sheet_layouts l ON l.id=s.layout_id
      WHERE s.exam_id=$1 ORDER BY s.serial`,
    [examId],
  );
  const items = rows.map((r) => {
    const layout = layoutFromRow({ ...r, id: r.layout_id });
    return {
      serial: String(r.serial),
      payload: makeVersionedPayload(signingKeys.activePrivateKey, signingKeys.activeKeyId, String(r.serial), layout.id),
      essayPayloads: Array.from({ length: layout.essayCount }, (_, index) =>
        makeVersionedPayload(signingKeys.activePrivateKey, signingKeys.activeKeyId, String(r.serial), layout.id, { number: index + 1, total: layout.essayCount })),
      layout,
    };
  });
  if (!items.length) return json({ error: "no_sheets" }, 404);
  return pdfResponse(await buildSheetsPdf(items, String(exam.name)));
});
