import { NextRequest } from "next/server";
import { HttpError, json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { getBundledPublicKeys } from "@/lib/crypto/sign";

/** Everything the observer app needs to keep working offline: committee, exam, public key, serials already bound in this exam. */
export const GET = route(async (req: NextRequest) => {
  const u = await requireRole(req, ["observer", "committee_head"]);
  const db = await getDb();
  const committees = await db.query(
    `SELECT c.id, c.name, c.expected_students, e.id AS exam_id, e.name AS exam_name,
            (SELECT string_agg(n.name,' / ' ORDER BY path.depth DESC)
               FROM org_node_closure path
               JOIN org_nodes n ON n.id=path.ancestor_id
              WHERE path.descendant_id=c.org_node_id) AS scope_path
       FROM user_committee_assignments a
       JOIN committees c ON c.id=a.committee_id
       JOIN exam_committees ec ON ec.committee_id=c.id AND ec.exam_id=$2
       JOIN exams e ON e.id=ec.exam_id
       WHERE a.user_id=$1 ORDER BY c.name`,
    [u.id, u.exam_id],
  );
  if (!committees.length) throw new HttpError(403, "no committee assignment");
  if (!u.committee_id) {
    return json({
      user: { id: u.id, name: u.display_name, role: u.role },
      committee: null,
      committees: committees.map((committee) => ({ id: committee.id, name: committee.name, examId: committee.exam_id, examName: committee.exam_name, scopePath: committee.scope_path })),
      exam: null,
      publicKeys: getBundledPublicKeys(),
      layouts: [],
      boundSerials: [],
      submittedSerials: [],
      closed: false,
    });
  }
  const c = (await db.query(
    `SELECT c.id, c.name, ec.expected_students, e.id AS exam_id, e.name AS exam_name
       FROM committees c
       JOIN exam_committees ec ON ec.committee_id=c.id AND ec.exam_id=$2
       JOIN exams e ON e.id=ec.exam_id
      WHERE c.id=$1`,
    [u.committee_id, u.exam_id],
  ))[0];
  if (!c) throw new HttpError(403, "committee not assigned");
  const bound = await db.query("SELECT s.serial, b.committee_id FROM bindings b JOIN sheets s ON s.id=b.sheet_id WHERE s.exam_id=$1", [c.exam_id]);
  const layouts = await db.query(
    `SELECT id, subject, exam_round, exam_year, question_count, choice_style, choice_count, true_false,
            answer_columns, essay_count, essay_lines, demo_watermark, manifest
       FROM sheet_layouts WHERE exam_id=$1 ORDER BY created_at DESC`,
    [c.exam_id],
  );
  const submitted = await db.query("SELECT s.serial FROM custody_events e JOIN sheets s ON s.id=e.sheet_id WHERE e.exam_id=$1 AND e.committee_id=$2 AND e.stage='committee_submit'", [c.exam_id, u.committee_id]);
  const closed = (await db.query("SELECT 1 FROM committee_closures WHERE exam_id=$1 AND committee_id=$2", [c.exam_id, u.committee_id])).length > 0;
  return json({
    user: { id: u.id, name: u.display_name, role: u.role },
    committee: { id: c.id, name: c.name, expected: c.expected_students },
    committees: committees.map((committee) => ({ id: committee.id, name: committee.name, examId: committee.exam_id, examName: committee.exam_name, scopePath: committee.scope_path })),
    exam: { id: c.exam_id, name: c.exam_name },
    publicKeys: getBundledPublicKeys(),
    layouts: layouts.map((l) => ({
      id: String(l.id), subject: String(l.subject), examRound: String(l.exam_round ?? "الدور الأول"),
      examYear: Number(l.exam_year ?? 2026), questionCount: Number(l.question_count),
      choiceStyle: l.choice_style, choiceCount: Number(l.choice_count ?? 4), trueFalse: Boolean(l.true_false ?? false),
      columns: Number(l.answer_columns ?? 2), essayCount: Number(l.essay_count), essayLines: Number(l.essay_lines),
      demoWatermark: Boolean(l.demo_watermark ?? false),
      manifest: typeof l.manifest === "string" ? JSON.parse(l.manifest) : l.manifest ?? undefined,
    })),
    boundSerials: bound.map((b) => b.serial), submittedSerials: submitted.map((s) => s.serial), closed,
  });
});
