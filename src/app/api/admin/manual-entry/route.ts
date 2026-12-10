import { NextRequest } from "next/server";
import { z } from "zod";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { requireCommitteeScope, requireExamScope } from "@/server/scopes";
import { appendEvent, raiseFlag } from "@/server/domain";
import { auditPrint } from "@/server/print-jobs";
import { randomUUID } from "node:crypto";

const Body = z.object({
  examId: z.string().min(1).max(64),
  sheetSerial: z.string().trim().min(1).max(64),
  studentCode: z.string().regex(/^\d{8}$/),
  committeeId: z.string().min(1).max(64),
  reason: z.string().trim().min(3).max(500),
  approvedBy: z.string().min(1).max(64),
});

export const POST = route(async (req: NextRequest) => {
  const actor = await requireRole(req, ["admin", "control"]);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  await requireExamScope(db, actor, parsed.data.examId);
  await requireCommitteeScope(db, actor, parsed.data.committeeId);
  const approver = (await db.query(
    `SELECT id,role,committee_id FROM users
      WHERE id=$1 AND role='committee_head' AND committee_id=$2`,
    [parsed.data.approvedBy, parsed.data.committeeId],
  ))[0];
  if (!approver) return json({ error: "committee_head_approval_required" }, 403);
  const sheet = (await db.query(
    "SELECT s.id,s.status FROM sheets s WHERE s.serial=$1 AND s.exam_id=$2 AND s.committee_id=$3",
    [parsed.data.sheetSerial, parsed.data.examId, parsed.data.committeeId],
  ))[0];
  if (!sheet) return json({ error: "sheet_not_found" }, 404);
  if (sheet.status === "voided") return json({ error: "sheet_voided" }, 409);

  const result = await db.tx(async (tx) => {
    await tx.query(
      `INSERT INTO manual_entry_events(id,exam_id,sheet_id,committee_id,reason,student_code,entered_by,approved_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), parsed.data.examId, sheet.id, parsed.data.committeeId,
        parsed.data.reason, parsed.data.studentCode, actor.id, parsed.data.approvedBy],
    );
    await tx.query(
      `INSERT INTO bindings(id,sheet_id,student_code,student_name_enc,committee_id,observer_id,client_id)
       VALUES($1,$2,$3,NULL,$4,$5,$6)
       ON CONFLICT(sheet_id) DO UPDATE SET student_code=excluded.student_code`,
      [randomUUID(), sheet.id, parsed.data.studentCode, parsed.data.committeeId, parsed.data.approvedBy, `manual-${randomUUID()}`],
    );
    await tx.query("UPDATE sheets SET status='bound' WHERE id=$1", [sheet.id]);
    const flag = await raiseFlag(tx, {
      exam_id: parsed.data.examId,
      sheet_id: sheet.id,
      committee_id: parsed.data.committeeId,
      type: "manual_entry",
      severity: "high",
      details: { reason: parsed.data.reason, approved_by: parsed.data.approvedBy },
      by: actor.id,
    });
    await appendEvent(tx, {
      exam_id: parsed.data.examId,
      sheet_id: sheet.id,
      stage: "manual_entry",
      actor_id: actor.id,
      committee_id: parsed.data.committeeId,
      payload: { student_code: parsed.data.studentCode, reason: parsed.data.reason, approved_by: parsed.data.approvedBy },
    });
    await auditPrint(tx, {
      actorId: actor.id,
      actorRole: actor.role,
      action: "manual_entry",
      scope: "committee",
      examId: parsed.data.examId,
      committeeId: parsed.data.committeeId,
      details: { sheetSerial: parsed.data.sheetSerial, reason: parsed.data.reason, approvedBy: parsed.data.approvedBy, flag },
    });
    return { ok: true, flag };
  });
  return json(result, 201);
});
