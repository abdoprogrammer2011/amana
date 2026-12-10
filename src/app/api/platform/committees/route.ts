import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { isGlobalAdmin, json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { canAccessNode, requireExamScope } from "@/server/scopes";

const Body = z.object({
  examId: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  cityNodeId: z.string().min(1).max(64),
  venueName: z.string().trim().min(2).max(160),
  expectedStudents: z.number().int().min(0).max(10000).nullable().optional(),
});

export const GET = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const examId = req.nextUrl.searchParams.get("examId");
  if (!examId) return json({ error: "exam_required" }, 400);
  const db = await getDb();
  await requireExamScope(db, user, examId);
  const committees = await db.query(
    `SELECT c.id, c.name, ec.expected_students, c.org_node_id,
            count(DISTINCT u.id)::int AS assigned_users
       FROM committees c
       JOIN exam_committees ec ON ec.committee_id=c.id AND ec.exam_id=$1
       LEFT JOIN user_committee_assignments a ON a.committee_id=c.id
       LEFT JOIN users u ON u.id=a.user_id AND u.exam_id=$1
      GROUP BY c.id, ec.expected_students ORDER BY c.name`,
    [examId],
  );
  return json({ committees });
});

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const exam = (await db.query("SELECT status FROM exams WHERE id=$1", [parsed.data.examId]))[0];
  if (!exam) return json({ error: "exam_not_found" }, 404);
  if (exam.status === "approved") return json({ error: "exam_approved" }, 409);
  await requireExamScope(db, user, parsed.data.examId);
  const venueAdmin = user.role === "venue_admin";
  if (!isGlobalAdmin(user) && !venueAdmin && !(await canAccessNode(db, user, parsed.data.cityNodeId))) {
    return json({ error: "parent_out_of_scope" }, 403);
  }
  if (venueAdmin) {
    const assignedVenue = (await db.query(
      `SELECT id FROM org_nodes
        WHERE id=$1 AND parent_id=$2 AND node_type='exam_venue' AND lower(name)=lower($3)`,
      [user.scope_node_id, parsed.data.cityNodeId, parsed.data.venueName],
    ))[0];
    if (!assignedVenue) return json({ error: "parent_out_of_scope" }, 403);
  }
  const city = (await db.query("SELECT node_type FROM org_nodes WHERE id=$1", [parsed.data.cityNodeId]))[0];
  if (!city || city.node_type !== "city") {
    return json({ error: "invalid_committee_parent" }, 400);
  }
  let created = false;
  const result = await db.tx(async (tx) => {
    const validCity = await tx.query(
      "SELECT id FROM org_nodes WHERE id=$1 AND node_type='city'",
      [parsed.data.cityNodeId],
    );
    if (!validCity.length) return null;
    let venueNode = (await tx.query(
      `SELECT id,name,node_type,parent_id FROM org_nodes
        WHERE parent_id=$1 AND node_type='exam_venue' AND lower(name)=lower($2)
        LIMIT 1`,
      [parsed.data.cityNodeId, parsed.data.venueName],
    ))[0];
    if (!venueNode) {
      const venueId = randomUUID();
      venueNode = (await tx.query(
        `INSERT INTO org_nodes(id,name,node_type,parent_id)
         VALUES($1,$2,'exam_venue',$3)
         ON CONFLICT DO NOTHING
         RETURNING id,name,node_type,parent_id`,
        [venueId, parsed.data.venueName, parsed.data.cityNodeId],
      ))[0];
      if (!venueNode) {
        venueNode = (await tx.query(
          `SELECT id,name,node_type,parent_id FROM org_nodes
            WHERE parent_id=$1 AND node_type='exam_venue' AND lower(name)=lower($2)
            LIMIT 1`,
          [parsed.data.cityNodeId, parsed.data.venueName],
        ))[0];
      }
    }
    if (!venueNode) throw new Error("committee_venue_creation_failed");

    const existingCommittee = (await tx.query(
      `SELECT c.id, c.name, c.expected_students, c.org_node_id
         FROM committees c JOIN org_nodes n ON n.id=c.org_node_id
        WHERE n.parent_id=$1 AND lower(c.name)=lower($2)
        ORDER BY c.id LIMIT 1`,
      [venueNode.id, parsed.data.name],
    ))[0];
    if (existingCommittee) return { committee: existingCommittee, venueNode };

    const id = randomUUID();
    const orgNodeId = randomUUID();
    await tx.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES($1,$2,'committee',$3)",
      [orgNodeId, parsed.data.name, venueNode.id],
    );
    const rows = await tx.query(
      `INSERT INTO committees(id,exam_id,name,expected_students,org_node_id)
       VALUES($1,$2,$3,$4,$5)
       RETURNING id,name,expected_students,org_node_id`,
      [id, parsed.data.examId, parsed.data.name, parsed.data.expectedStudents ?? null, orgNodeId],
    );
    created = true;
    return { committee: rows[0], venueNode };
  });
  if (!result) return json({ error: "invalid_committee_parent" }, 400);
  return json({ ...result, created }, created ? 201 : 200);
});
