import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { json, requireRole, route } from "@/server/auth";
import { getDb, type Row } from "@/server/db";

const Config = z.object({
  subject: z.string().trim().min(2).max(100),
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
}).refine((config) => config.trueFalse ? config.choiceCount === 2 : config.choiceCount >= 3);

export const GET = route(async (req: NextRequest) => {
  await requireRole(req, ["admin"]);
  const examId = req.nextUrl.searchParams.get("examId");
  if (!examId) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const templates = await db.query<Row>(
    "SELECT id, name, config, created_at FROM sheet_templates WHERE exam_id=$1 ORDER BY name",
    [examId],
  );
  return json({ templates: templates.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    config: typeof row.config === "string" ? JSON.parse(row.config) : row.config,
    createdAt: row.created_at,
  })) });
});

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const bodySchema = z.object({
    examId: z.string().min(1),
    name: z.string().trim().min(1).max(80),
    config: Config,
  });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const exam = (await db.query("SELECT id FROM exams WHERE id=$1", [parsed.data.examId]))[0];
  if (!exam) return json({ error: "no_exam" }, 404);
  const row = (await db.query<Row>(
    `INSERT INTO sheet_templates(id, exam_id, name, config, created_by)
     VALUES ($1,$2,$3,$4::jsonb,$5)
     ON CONFLICT (exam_id, name) DO UPDATE SET config=EXCLUDED.config
     RETURNING id, name`,
    [randomUUID(), parsed.data.examId, parsed.data.name, JSON.stringify(parsed.data.config), user.id],
  ))[0];
  return json({ id: String(row.id), name: String(row.name) });
});
