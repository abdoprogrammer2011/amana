import { NextRequest } from "next/server";
import { z } from "zod";
import { isGlobalAdmin, json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";

/** Approve the exam (starts the PII retention clock). Answer keys are entered by control per sheet layout. */
const Body = z.object({ examId: z.string().default("exam-demo"), approve: z.boolean().optional() });
export const POST = route(async (req: NextRequest) => {
  const u = await requireRole(req, ["admin"]);
  if (!isGlobalAdmin(u)) return json({ error: "global_admin_required" }, 403);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  if (b.data.approve) {
    const open = (await db.query("SELECT count(*)::int AS n FROM flags WHERE exam_id=$1 AND status='open'", [b.data.examId]))[0].n;
    if (open > 0) return json({ error: "open_flags", open }, 409);
    await db.query("UPDATE exams SET status='approved', approved_at=coalesce(approved_at, now()) WHERE id=$1", [b.data.examId]);
  }
  return json({ ok: true });
});
