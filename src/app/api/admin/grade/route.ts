import { NextRequest } from "next/server";
import { z } from "zod";
import { isGlobalAdmin, json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { gradeExam } from "@/server/receipt";

/** Re-grade clean sheets for one stored answer key/layout. */
const Body = z.object({ examId: z.string().default("exam-demo"), layoutId: z.string().min(1).max(64).optional() });
export const POST = route(async (req: NextRequest) => {
  const u = await requireRole(req, ["admin"]);
  if (!isGlobalAdmin(u)) return json({ error: "global_admin_required" }, 403);
  const b = Body.safeParse(await req.json().catch(() => ({})));
  if (!b.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const r = await db.tx((q) => gradeExam(q, b.data.examId, u.id, b.data.layoutId));
  return json(r, r.ok ? 200 : 409);
});
