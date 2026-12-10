import { NextRequest } from "next/server";
import { z } from "zod";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";

export const GET = route(async (req: NextRequest) => {
  await requireRole(req, ["admin"]);
  const db = await getDb();
  const page = z.coerce.number().int().min(1).default(1).parse(req.nextUrl.searchParams.get("page") ?? "1");
  const pageSize = z.coerce.number().int().min(10).max(100).default(25).parse(req.nextUrl.searchParams.get("pageSize") ?? "25");
  const action = req.nextUrl.searchParams.get("action")?.trim().slice(0, 80) ?? "";
  const examId = req.nextUrl.searchParams.get("examId")?.trim() ?? "";
  const rows = await db.query(
    `SELECT l.id,l.actor_id,u.username,u.display_name,l.actor_role,l.action,l.scope,l.exam_id,
            l.committee_id,c.name AS committee_name,l.details,l.created_at
       FROM admin_audit_log l
       LEFT JOIN users u ON u.id=l.actor_id
       LEFT JOIN committees c ON c.id=l.committee_id
      WHERE ($1='' OR l.action=$1)
        AND ($4='' OR l.exam_id=$4)
      ORDER BY l.created_at DESC
      LIMIT $2 OFFSET $3`,
    [action, pageSize, (page - 1) * pageSize, examId],
  );
  const total = (await db.query(
    "SELECT count(*)::int AS count FROM admin_audit_log WHERE ($1='' OR action=$1) AND ($2='' OR exam_id=$2)",
    [action, examId],
  ))[0].count as number;
  return json({ entries: rows, page, pageSize, pageCount: Math.ceil(total / pageSize) });
});
