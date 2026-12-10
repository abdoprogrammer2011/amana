import { NextRequest } from "next/server";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { detectAnomalies, type Ev } from "@/lib/anomaly";

/** Live dashboard data. Computed from the database on every call; nothing is cached or hardcoded. */
export const GET = route(async (req: NextRequest) => {
  await requireRole(req, ["admin"]);
  const examId = req.nextUrl.searchParams.get("examId") ?? "exam-demo";
  const db = await getDb();
  const exam = (await db.query(
    `SELECT id, name, status, approved_at,
            EXISTS (SELECT 1 FROM sheet_layouts l WHERE l.exam_id=exams.id AND l.answer_key IS NOT NULL) AS has_key
       FROM exams WHERE id=$1`,
    [examId],
  ))[0];
  if (!exam) return json({ error: "exam_out_of_scope" }, 404);
  const committees = await db.query(
    `SELECT c.id, c.name, c.org_node_id, ec.expected_students,
       (SELECT string_agg(n.name,' / ' ORDER BY path.depth DESC)
          FROM org_node_closure path
          JOIN org_nodes n ON n.id=path.ancestor_id
         WHERE path.descendant_id=c.org_node_id) AS scope_path,
       (SELECT count(*)::int FROM bindings b JOIN sheets s ON s.id=b.sheet_id WHERE s.exam_id=$1 AND b.committee_id=c.id) AS bound,
       (SELECT count(DISTINCT e.sheet_id)::int FROM custody_events e WHERE e.exam_id=$1 AND e.committee_id=c.id AND e.stage='committee_submit') AS submitted,
       (SELECT count(DISTINCT e.sheet_id)::int FROM custody_events e WHERE e.exam_id=$1 AND e.committee_id=c.id AND e.stage='control_receive' AND e.payload->>'result'='match') AS control,
       (SELECT count(DISTINCT e.sheet_id)::int FROM custody_events e WHERE e.exam_id=$1 AND e.committee_id=c.id AND e.stage='grading_receive' AND e.payload->>'result'='match') AS grading,
       (SELECT closed_at FROM committee_closures cc WHERE cc.exam_id=$1 AND cc.committee_id=c.id) AS closed_at,
       (SELECT count(*)::int FROM flags f WHERE f.exam_id=$1 AND f.committee_id=c.id AND f.status='open') AS open_flags
     FROM exam_committees ec JOIN committees c ON c.id=ec.committee_id
     WHERE ec.exam_id=$1 ORDER BY c.name`, [examId]);
  const flags = await db.query(
    `SELECT f.id, f.type, f.severity, f.status, f.committee_id, f.details, f.created_at, s.serial
       FROM flags f LEFT JOIN sheets s ON s.id=f.sheet_id WHERE f.exam_id=$1 ORDER BY f.status DESC, f.created_at DESC LIMIT 200`, [examId]);
  const rows = await db.query("SELECT sheet_id, stage, actor_id, committee_id, ts, payload FROM custody_events WHERE exam_id=$1 ORDER BY seq", [examId]);
  const events: Ev[] = rows.map((r) => ({ ...r, payload: typeof r.payload === "string" ? JSON.parse(r.payload) : r.payload }) as Ev);
  const byType = await db.query("SELECT type, count(*)::int AS n FROM flags WHERE exam_id=$1 GROUP BY type ORDER BY n DESC", [examId]);
  const grades = await db.query("SELECT count(*)::int AS n, coalesce(avg(g.score),0)::float AS avg FROM grades g JOIN sheets s ON s.id=g.sheet_id WHERE s.exam_id=$1", [examId]);
  const receipts = await db.query(
    `SELECT s.serial, r.token FROM receipts r JOIN sheets s ON s.id=r.sheet_id WHERE s.exam_id=$1 ORDER BY s.serial LIMIT 200`, [examId]);
  const timeline = events.slice(-60).reverse().map((e) => ({ ts: e.ts, stage: e.stage, committee_id: e.committee_id, result: e.payload.result ?? null }));
  const heatmap = await db.query(
    `SELECT governorate.id AS governorate_id, governorate.name AS governorate_name,
            count(DISTINCT c.id)::int AS committee_count,
            count(DISTINCT f.id)::int AS open_flags
       FROM org_nodes governorate
       LEFT JOIN org_node_closure committee_path
         ON committee_path.ancestor_id=governorate.id
       LEFT JOIN committees c
         ON c.org_node_id=committee_path.descendant_id
       LEFT JOIN exam_committees ec
         ON ec.committee_id=c.id AND ec.exam_id=$1
       LEFT JOIN flags f
         ON f.committee_id=c.id AND f.exam_id=ec.exam_id AND f.status='open'
      WHERE governorate.node_type='governorate'
        AND (c.id IS NULL OR ec.committee_id IS NOT NULL)
      GROUP BY governorate.id, governorate.name
      ORDER BY open_flags DESC, governorate.name`,
    [examId],
  );
  return json({ exam, committees, flags, byType, heatmap, anomalies: detectAnomalies(events), timeline, receipts, grades: grades[0], eventCount: events.length, at: new Date().toISOString() });
});
