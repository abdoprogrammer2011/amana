import { NextRequest } from "next/server";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";

export const GET = route(async (req: NextRequest) => {
  await requireRole(req, ["admin"]);
  const db = await getDb();
  const exams = await db.query(
    `SELECT e.id, e.name, e.status, e.created_at,
            count(DISTINCT c.id)::int AS committee_count,
            count(DISTINCT s.id)::int AS sheet_count
       FROM exams e
       LEFT JOIN exam_committees ec ON ec.exam_id=e.id
       LEFT JOIN committees c ON c.id=ec.committee_id
       LEFT JOIN sheets s ON s.exam_id=e.id
      GROUP BY e.id ORDER BY e.created_at DESC`,
  );
  return json({ exams });
});
