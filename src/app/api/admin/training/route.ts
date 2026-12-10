import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { requireCommitteeScope, requireExamScope } from "@/server/scopes";
import { loadSigningKeyRing, makeVersionedPayload } from "@/lib/crypto/server-keys";

const Body = z.object({
  examId: z.string().min(1).max(64),
  committeeId: z.string().min(1).max(64),
  activate: z.boolean().default(true),
});

export const GET = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const db = await getDb();
  const examId = req.nextUrl.searchParams.get("examId");
  if (!examId) return json({ error: "exam_required" }, 400);
  await requireExamScope(db, user, examId);
  const sessions = await db.query(
    `SELECT t.id,t.exam_id,t.committee_id,c.name AS committee_name,t.active,t.created_at
       FROM training_sessions t JOIN committees c ON c.id=t.committee_id
      WHERE t.exam_id=$1 AND t.active=true
      ORDER BY t.created_at DESC`,
    [examId],
  );
  return json({ sessions });
});

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  await requireExamScope(db, user, parsed.data.examId);
  await requireCommitteeScope(db, user, parsed.data.committeeId);

  if (!parsed.data.activate) {
    await db.query(
      "UPDATE training_sessions SET active=false WHERE exam_id=$1 AND committee_id=$2",
      [parsed.data.examId, parsed.data.committeeId],
    );
    return json({ active: false });
  }

  const result = await db.tx(async (tx) => {
    await tx.query(
      "UPDATE training_sessions SET active=false WHERE exam_id=$1 AND committee_id=$2",
      [parsed.data.examId, parsed.data.committeeId],
    );
    const sessionId = randomUUID();
    await tx.query(
      "INSERT INTO training_sessions(id,exam_id,committee_id,created_by,active) VALUES($1,$2,$3,$4,true)",
      [sessionId, parsed.data.examId, parsed.data.committeeId, user.id],
    );

    const trainingLayoutId = `training-${sessionId}`;
    await tx.query(
      `INSERT INTO sheet_layouts(id,exam_id,subject,exam_round,exam_year,question_count,choice_style,
                                 choice_count,true_false,answer_columns,essay_count,essay_lines,demo_watermark,manifest)
       VALUES($1,$2,'تدريب مراقب - بيانات وهمية','تدريب',2026,10,'arabic',4,false,2,0,5,true,'{}'::jsonb)
       ON CONFLICT(id) DO NOTHING`,
      [trainingLayoutId, parsed.data.examId],
    );
    const signingKeys = loadSigningKeyRing();
    const payloads: string[] = [];
    for (let index = 1; index <= 5; index++) {
      const serial = `TRAIN-${sessionId.slice(0, 8).toUpperCase()}-${index}`;
      const sheetId = randomUUID();
      await tx.query(
        "INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id,status) VALUES($1,$2,$3,$4,$5,'issued')",
        [sheetId, serial, parsed.data.examId, trainingLayoutId, parsed.data.committeeId],
      );
      payloads.push(makeVersionedPayload(signingKeys.activePrivateKey, signingKeys.activeKeyId, serial, trainingLayoutId));
    }
    return { sessionId, payloads };
  });
  return json({ active: true, sessionId: result.sessionId, fakePayloads: result.payloads }, 201);
});
