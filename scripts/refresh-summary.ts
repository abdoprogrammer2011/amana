import { getPrivilegedDb } from "../src/server/db";

async function main() {
  const db = await getPrivilegedDb();
  const targetExamId = process.env.REFRESH_EXAM_ID?.trim() || null;
  const result = (await db.query<{ refresh_exam_committee_summary: number }>(
    "SELECT refresh_exam_committee_summary($1)::int AS refresh_exam_committee_summary",
    [targetExamId],
  ))[0];
  console.log(JSON.stringify({ refreshedRows: result.refresh_exam_committee_summary, examId: targetExamId }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
