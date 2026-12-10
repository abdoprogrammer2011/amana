/** Retention job: delete encrypted student names N days after the exam was approved (env PII_RETENTION_DAYS, default 30). */
import { getDb, type Queryable } from "./db";

export async function purgeExpiredPii(q?: Queryable, days = Number(process.env.PII_RETENTION_DAYS ?? 30), now = new Date()): Promise<number> {
  const db = q ?? (await getDb());
  const cutoff = new Date(now.getTime() - days * 86400_000).toISOString();
  const rows = await db.query(
    `UPDATE bindings SET student_name_enc = NULL
      WHERE student_name_enc IS NOT NULL
        AND sheet_id IN (SELECT s.id FROM sheets s JOIN exams e ON e.id = s.exam_id WHERE e.approved_at IS NOT NULL AND e.approved_at <= $1::timestamptz)
      RETURNING id`, [cutoff]);
  return rows.length;
}
