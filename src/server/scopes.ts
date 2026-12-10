import { HttpError, isGlobalAdmin, type SessionUser } from "./auth";
import type { Queryable } from "./db";

export async function canAccessNode(db: Queryable, user: SessionUser, nodeId: string) {
  if (isGlobalAdmin(user)) return true;
  const rows = await db.query<{ allowed: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM org_node_closure
       WHERE ancestor_id=$1 AND descendant_id=$2
     ) AS allowed`,
    [user.scope_node_id, nodeId],
  );
  return Boolean(rows[0]?.allowed);
}

export async function canAccessExam(db: Queryable, user: SessionUser, examId: string) {
  if (isGlobalAdmin(user)) return true;
  if (user.role === "observer" || user.role === "committee_head") {
    const assignments = await db.query<{ allowed: boolean }>(
      `SELECT EXISTS(
         SELECT 1 FROM user_committee_assignments a
         JOIN exam_committees ec ON ec.committee_id=a.committee_id
         JOIN users u ON u.id=a.user_id
         WHERE a.user_id=$1 AND ec.exam_id=$2 AND u.exam_id=$2
       ) AS allowed`,
      [user.id, examId],
    );
    return Boolean(assignments[0]?.allowed);
  }
  const rows = await db.query<{ allowed: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM exam_venue_assignments a
       JOIN org_node_closure path ON path.descendant_id=a.venue_node_id
       WHERE a.exam_id=$1 AND path.ancestor_id=$2
     ) OR EXISTS(
       SELECT 1 FROM committees c
       JOIN exam_committees ec ON ec.committee_id=c.id AND ec.exam_id=$1
       JOIN org_node_closure path ON path.descendant_id=c.org_node_id
       WHERE path.ancestor_id=$2
     ) AS allowed`,
    [examId, user.scope_node_id],
  );
  return Boolean(rows[0]?.allowed);
}

export async function requireExamScope(db: Queryable, user: SessionUser, examId: string) {
  if (!(await canAccessExam(db, user, examId))) throw new HttpError(403, "exam_out_of_scope");
}

export async function requireCommitteeScope(db: Queryable, user: SessionUser, committeeId: string) {
  if (isGlobalAdmin(user)) return;
  if (user.committee_id === committeeId) return;
  const rows = await db.query<{ allowed: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM committees c
       JOIN org_node_closure path ON path.descendant_id=c.org_node_id
       WHERE c.id=$1 AND path.ancestor_id=$2
     ) AS allowed`,
    [committeeId, user.scope_node_id],
  );
  if (!rows[0]?.allowed) throw new HttpError(403, "committee_out_of_scope");
}
