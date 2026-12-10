import { NextRequest } from "next/server";
import { isGlobalAdmin, json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { verifyExamChain } from "@/server/domain";

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  if (!isGlobalAdmin(user)) return json({ error: "global_admin_required" }, 403);
  const examId = req.nextUrl.searchParams.get("examId") ?? "exam-demo";
  const db = await getDb();
  return json(await verifyExamChain(db, examId));
});
