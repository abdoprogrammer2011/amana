import { NextRequest } from "next/server";
import { z } from "zod";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { requireCommitteeScope, requireExamScope } from "@/server/scopes";
import { issueReplacement } from "@/server/replacements";
import { auditPrint } from "@/server/print-jobs";

const Body = z.object({
  examId: z.string().min(1).max(64),
  oldSerial: z.string().trim().min(1).max(64),
  reason: z.enum(["lost", "damaged"]),
  reasonNote: z.string().trim().min(3).max(500),
});

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  await requireExamScope(db, user, parsed.data.examId);
  const old = (await db.query(
    "SELECT s.committee_id FROM sheets s WHERE s.serial=$1 AND s.exam_id=$2",
    [parsed.data.oldSerial, parsed.data.examId],
  ))[0];
  if (!old) return json({ error: "sheet_not_found" }, 404);
  await requireCommitteeScope(db, user, String(old.committee_id));

  const result = await db.tx(async (tx) => {
    const replacement = await issueReplacement(tx, user, parsed.data);
    await auditPrint(tx, {
      actorId: user.id,
      actorRole: user.role,
      action: "sheet_replacement_issued",
      scope: "committee",
      examId: parsed.data.examId,
      committeeId: String(old.committee_id),
      details: {
        oldSerial: parsed.data.oldSerial,
        replacementSerial: replacement.replacementSerial,
        reason: parsed.data.reason,
        reasonNote: parsed.data.reasonNote,
      },
    });
    return replacement;
  });

  return new Response(Buffer.from(result.pdf), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="amana-replacement-${result.replacementSerial}.pdf"`,
      "x-amana-old-serial": result.oldSerial,
      "x-amana-replacement-serial": result.replacementSerial,
    },
  });
});

export const GET = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const examId = req.nextUrl.searchParams.get("examId");
  if (!examId) return json({ error: "exam_required" }, 400);
  const db = await getDb();
  await requireExamScope(db, user, examId);
  const replacements = await db.query(
    `SELECT r.id,r.created_at,r.reason,r.reason_note,r.old_sheet_id,r.replacement_sheet_id,
            old.serial AS old_serial,new.serial AS replacement_serial,r.committee_id
       FROM sheet_replacements r
       JOIN sheets old ON old.id=r.old_sheet_id
       JOIN sheets new ON new.id=r.replacement_sheet_id
      WHERE r.exam_id=$1
      ORDER BY r.created_at DESC
      LIMIT 200`,
    [examId],
  );
  return json({ replacements });
});
