/** Public receipt + objection data, reachable only with the per-sheet token printed on the student's stub. */
import type { Queryable, Row } from "./db";

export type StageRecord = { stage: string; ts: string; hash: string; result: string | null };
export type FingerprintRecord = {
  id: string;
  stage: string;
  attempt: number;
  answers: string;
  conf: number[];
  code_digits: string;
  confidence: number;
  fingerprint_hash: string;
  image_id: string | null;
  created_at: string;
};
export type Receipt = {
  sheet_id: string;
  serial: string;
  status: string;
  exam_name: string;
  exam_status: string;
  student_code: string | null;
  committee_name: string | null;
  submitted_at: string | null;
  stages: StageRecord[];
  fingerprints: FingerprintRecord[];
};

const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v) as any;

export async function loadReceipt(q: Queryable, token: string): Promise<Receipt | null> {
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(token)) return null;
  const head = (await q.query<Row>(
    `SELECT s.id AS sheet_id, s.serial, s.status, e.name AS exam_name, e.status AS exam_status,
            b.student_code, c.name AS committee_name
       FROM receipts r
       JOIN sheets s ON s.id = r.sheet_id
       JOIN exams e ON e.id = s.exam_id
       LEFT JOIN bindings b ON b.sheet_id = s.id
       LEFT JOIN committees c ON c.id = b.committee_id
      WHERE r.token = $1`, [token]))[0];
  if (!head) return null;

  const events = await q.query<Row>(
    "SELECT stage, ts, hash, payload FROM custody_events WHERE sheet_id=$1 ORDER BY seq", [head.sheet_id]);
  const stages: StageRecord[] = events.map((e) => ({
    stage: e.stage, ts: e.ts, hash: e.hash, result: json(e.payload)?.result ?? null,
  }));
  const submitted = events.find((e) => e.stage === "committee_submit");

  const fps = await q.query<Row>(
    `SELECT id, stage, attempt, answers_vector, fingerprint_hash, code_digits, confidence, image_ref, created_at
       FROM fingerprints WHERE sheet_id=$1 ORDER BY created_at, attempt`, [head.sheet_id]);
  const fingerprints: FingerprintRecord[] = fps.map((f) => {
    const v = json(f.answers_vector) ?? {};
    return {
      id: f.id, stage: f.stage, attempt: f.attempt,
      answers: String(v.a ?? ""), conf: Array.isArray(v.c) ? v.c : [],
      code_digits: f.code_digits, confidence: f.confidence,
      fingerprint_hash: f.fingerprint_hash, image_id: f.image_ref ?? null,
      created_at: String(f.created_at),
    };
  });

  return {
    sheet_id: head.sheet_id, serial: head.serial, status: head.status,
    exam_name: head.exam_name, exam_status: head.exam_status,
    student_code: head.student_code ?? null, committee_name: head.committee_name ?? null,
    submitted_at: submitted ? submitted.ts : null, stages, fingerprints,
  };
}

/** Which questions differ between the first submission and a later stage. */
export function differingQuestions(a: string, b: string): number[] {
  const out: number[] = [];
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) out.push(i + 1);
  return out;
}

/**
 * Grade every clean sheet that reached the grading desk, using the exam's answer key.
 * Used when the key is uploaded after the sheets were already received.
 */
export async function gradeExam(q: Queryable, examId: string, by: string, layoutId?: string) {
  const exam = layoutId
    ? (await q.query<Row>("SELECT answer_key, essay_count FROM sheet_layouts WHERE id=$1 AND exam_id=$2", [layoutId, examId]))[0]
    : (await q.query<Row>("SELECT answer_key, 0 AS essay_count FROM exams WHERE id=$1", [examId]))[0];
  const key = exam?.answer_key as string | undefined;
  if (!key) return { ok: false as const, error: "no_answer_key" as const };

  const rows = layoutId
    ? await q.query<Row>(
      `SELECT s.id, f.answers_vector
         FROM sheets s
         JOIN LATERAL (
           SELECT answers_vector FROM fingerprints
            WHERE sheet_id = s.id AND stage = 'grading_receive'
            ORDER BY attempt DESC LIMIT 1
         ) f ON true
        WHERE s.exam_id = $1 AND s.layout_id = $2 AND s.status = 'grading_received'`,
      [examId, layoutId],
    )
    : await q.query<Row>(
      `SELECT s.id, f.answers_vector
         FROM sheets s
         JOIN LATERAL (
           SELECT answers_vector FROM fingerprints
            WHERE sheet_id = s.id AND stage = 'grading_receive'
            ORDER BY attempt DESC LIMIT 1
         ) f ON true
        WHERE s.exam_id = $1 AND s.status = 'grading_received'`,
      [examId],
    );

  let graded = 0;
  for (const r of rows) {
    const answers = String(json(r.answers_vector)?.a ?? "");
    if (answers.length !== key.length) continue;
    let score = 0;
    const marks: string[] = [];
    for (let i = 0; i < key.length; i++) { const ok = answers[i] === key[i]; if (ok) score++; marks.push(ok ? "1" : "0"); }
    await q.query(
      `INSERT INTO grades(sheet_id, score, total, details, graded_by) VALUES ($1,$2,$3,$4::jsonb,$5)
       ON CONFLICT (sheet_id) DO UPDATE SET score=$2, total=$3, details=$4::jsonb, graded_by=$5`,
      [r.id, score, key.length, JSON.stringify({ marks: marks.join(""), essayCount: Number(exam.essay_count ?? 0) }), by]);
    graded++;
  }
  return { ok: true as const, graded, considered: rows.length, total: key.length };
}
