/** Seed: 1 exam, 3 committees, users for every role, 30 signed sheets. Idempotent. */
import { randomUUID } from "node:crypto";
import { getPrivilegedDb } from "../src/server/db";
import { hashPassword } from "../src/server/auth";
import { loadPrivateKey, makePayload } from "../src/lib/crypto/server-keys";

export async function seed(opts: { sheets?: number; password?: string } = {}) {
  if (process.env.NODE_ENV === "production" || process.env.DATABASE_URL || process.env.MIGRATION_DATABASE_URL) {
    throw new Error("Demo seed data is restricted to local development; migrations do not create demo records.");
  }
  const db = await getPrivilegedDb();
  const pw = opts.password ?? process.env.SEED_PASSWORD;
  if (!pw) throw new Error("Set SEED_PASSWORD before seeding demo accounts.");
  const n = opts.sheets ?? 30;
  if ((await db.query("SELECT 1 FROM exams WHERE id='exam-demo'")).length) return { skipped: true };
  const hash = hashPassword(pw);
  await db.tx(async (q) => {
    await q.query("INSERT INTO exams(id,name) VALUES ('exam-demo','امتحان تجريبي - للمحاكاة فقط')");
    await q.query(
      "INSERT INTO sheet_layouts(id,exam_id,subject,question_count,choice_style,essay_count,essay_lines) VALUES ('legacy-exam-demo','exam-demo','امتحان تجريبي - للمحاكاة فقط',50,'arabic',0,5)",
    );
    for (const i of [1, 2, 3]) {
      const committeeId = `c${i}`;
      const nodeId = `org-committee-${committeeId}`;
      await q.query(
        "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES($1,$2,'committee','org-legacy-venue')",
        [nodeId, `لجنة ${committeeId.slice(1)}`],
      );
      await q.query(
        "INSERT INTO committees(id,exam_id,name,expected_students,org_node_id) VALUES ($1,'exam-demo',$2,10,$3)",
        [committeeId, `لجنة ${i}`, nodeId],
      );
    }
    const users: [string, string, string, string | null][] = [
      ["admin", "مدير النظام", "admin", null], ["control1", "مسؤول الكنترول", "control", null], ["grader1", "المصحح", "grader", null],
      ["obs1", "مراقب لجنة 1", "observer", "c1"], ["obs2", "مراقب لجنة 2", "observer", "c2"], ["obs3", "مراقب لجنة 3", "observer", "c3"],
      ["head1", "رئيس لجنة 1", "committee_head", "c1"], ["head2", "رئيس لجنة 2", "committee_head", "c2"], ["head3", "رئيس لجنة 3", "committee_head", "c3"],
    ];
    for (const [u, name, role, c] of users) {
      const userId = randomUUID();
      const scopeNodeId = c ? `org-committee-${c}` : "org-ministry-eg";
      await q.query(
        `INSERT INTO users(id,username,password_hash,display_name,role,committee_id,exam_id,scope_node_id)
         VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $5 IN ('control','grader') THEN 'exam-demo' ELSE NULL END,$7)`,
        [userId, u, hash, name, role, c, scopeNodeId],
      );
      if (c) await q.query(
        "INSERT INTO user_committee_assignments(user_id,committee_id,scope_node_id) VALUES($1,$2,$3)",
        [userId, c, scopeNodeId],
      );
    }
    const committeeIds = ["c1", "c2", "c3"];
    for (let i = 0; i < n; i++) await q.query(
      "INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id) VALUES ($1,$2,'exam-demo','legacy-exam-demo',$3)",
      [randomUUID(), String(100001 + i), committeeIds[i % committeeIds.length]],
    );
    await q.query("SELECT setval('sheet_serial_seq', coalesce((SELECT max(serial::bigint) FROM sheets WHERE serial ~ '^[0-9]+$'),100000), true)");
  });
  return { skipped: false, sheets: n, password: pw };
}
const priv = () => loadPrivateKey();
export { priv, makePayload };

if (process.argv[1]?.endsWith("seed.ts")) {
  seed().then((r) => { console.log(r); process.exit(0); }).catch((e) => { console.error(e); process.exit(1); });
}
