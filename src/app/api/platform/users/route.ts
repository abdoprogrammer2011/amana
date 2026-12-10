import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { hashPassword, json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { canAccessNode } from "@/server/scopes";

const Role = z.enum(["observer", "committee_head", "control", "grader", "governorate_admin", "venue_admin"]);
const Body = z.object({
  username: z.string().trim().min(3).max(64).regex(/^[A-Za-z0-9._-]+$/),
  displayName: z.string().trim().min(2).max(120),
  role: Role,
  examId: z.string().min(1).max(64).nullable(),
  scopeNodeId: z.string().min(1).max(64),
  committeeIds: z.array(z.string().min(1).max(64)).max(500),
});

export const GET = route(async (req: NextRequest) => {
  await requireRole(req, ["admin"]);
  const examId = req.nextUrl.searchParams.get("examId");
  const db = await getDb();
  const users = await db.query(
    `SELECT u.id, u.username, u.display_name, u.role, u.scope_node_id, u.must_change_password,
            coalesce(array_agg(c.name ORDER BY c.name) FILTER (WHERE c.id IS NOT NULL), ARRAY[]::text[]) AS committees
       FROM users u
       LEFT JOIN user_committee_assignments a ON a.user_id=u.id
       LEFT JOIN committees c ON c.id=a.committee_id
      WHERE left(u.username,9) <> 'archived_'
        AND ($1::text IS NULL OR u.exam_id=$1)
      GROUP BY u.id ORDER BY u.display_name`,
    [examId],
  );
  return json({ users });
});

export const POST = route(async (req: NextRequest) => {
  const actor = await requireRole(req, ["admin"]);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request", details: parsed.error.flatten() }, 400);
  const data = parsed.data;
  const regularRoles = ["observer", "committee_head", "control", "grader"];
  const roleAllowed = actor.role === "super_admin"
    || (actor.role === "admin" && regularRoles.includes(data.role))
    || (actor.role === "governorate_admin" && ["venue_admin", ...regularRoles].includes(data.role))
    || (actor.role === "venue_admin" && regularRoles.includes(data.role));
  if (!roleAllowed) return json({ error: "role_out_of_scope" }, 403);
  if (data.role === "observer" || data.role === "committee_head") {
    if (!data.committeeIds.length) return json({ error: "committee_required" }, 400);
  } else if (data.committeeIds.length) {
    return json({ error: "role_cannot_be_assigned_to_committees" }, 400);
  }
  const regionalRole = ["governorate_admin", "venue_admin"].includes(data.role);
  if (regionalRole && data.examId) return json({ error: "regional_admin_has_no_exam" }, 400);
  if (!regionalRole && !data.examId) return json({ error: "exam_required" }, 400);
  if (new Set(data.committeeIds).size !== data.committeeIds.length) {
    return json({ error: "duplicate_committee" }, 400);
  }
  const db = await getDb();
  if (!(await canAccessNode(db, actor, data.scopeNodeId))) return json({ error: "scope_out_of_scope" }, 403);
  const scopeNode = (await db.query("SELECT node_type FROM org_nodes WHERE id=$1", [data.scopeNodeId]))[0];
  if (!scopeNode) return json({ error: "scope_not_found" }, 404);
  const expectedType = data.role === "governorate_admin" ? "governorate"
    : data.role === "venue_admin" ? "exam_venue" : null;
  if (expectedType && scopeNode.node_type !== expectedType) return json({ error: "role_scope_type_mismatch" }, 400);
  if (data.examId) {
    const exam = (await db.query("SELECT status FROM exams WHERE id=$1", [data.examId]))[0];
    if (!exam) return json({ error: "exam_not_found" }, 404);
    if (exam.status === "approved") return json({ error: "exam_approved" }, 409);
  }
  if (data.committeeIds.length) {
    const assigned = await db.query(
      `SELECT c.id FROM committees c
       JOIN exam_committees ec ON ec.committee_id=c.id AND ec.exam_id=$1
       JOIN org_node_closure path ON path.descendant_id=c.org_node_id
       WHERE c.id=ANY($2::text[]) AND path.ancestor_id=$3`,
      [data.examId, data.committeeIds, data.scopeNodeId],
    );
    if (assigned.length !== data.committeeIds.length) return json({ error: "committees_must_belong_to_exam_and_scope" }, 400);
  }
  const id = randomUUID();
  const temporaryPassword = randomBytes(18).toString("base64url");
  const firstCommitteeId = data.committeeIds[0] ?? null;
  const inserted = await db.tx(async (tx) => {
    const userRows = await tx.query(
      `INSERT INTO users(id, username, password_hash, display_name, role, committee_id, exam_id, scope_node_id, must_change_password)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,true)
       ON CONFLICT (username) DO NOTHING
       RETURNING id`,
      [id, data.username, hashPassword(temporaryPassword), data.displayName, data.role, firstCommitteeId, data.examId, data.scopeNodeId],
    );
    if (!userRows.length) return false;
    for (const committeeId of data.committeeIds) {
      await tx.query(
        `INSERT INTO user_committee_assignments(user_id,committee_id,assigned_by,scope_node_id)
         SELECT $1,id,$3,org_node_id FROM committees WHERE id=$2`,
        [id, committeeId, actor.id],
      );
    }
    return true;
  });
  if (!inserted) return json({ error: "username_exists" }, 409);
  return json({
    user: { id, username: data.username, display_name: data.displayName, role: data.role, scope_node_id: data.scopeNodeId, must_change_password: true },
    temporaryPassword,
  }, 201);
});
