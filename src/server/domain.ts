/**
 * Domain actions: bind, submit, close committee, receive. All authorization (role, committee scope)
 * and anti-fraud flags live here, so API routes and tests exercise the same code.
 * Every function takes the acting user and a Queryable (a transaction in production).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { getBundledPublicKeys, verifyPayload } from "@/lib/crypto/sign";
import { encryptPii } from "@/lib/crypto/pii";
import { GENESIS_HASH, makeEvent, verifyChain, type ChainEvent } from "@/lib/hashchain";
import { fingerprintHash } from "@/lib/vision/reader";
import { codeMatchesTyped, compareFingerprints } from "@/lib/vision/compare";
import { COMPARE } from "@/config/app";
import { SHEET } from "@/config/sheet";
import type { Queryable, Row } from "./db";
import { HttpError, type SessionUser } from "./auth";
import { replayOfflineEvent, storeOfflineEvent } from "./offline-events";

export const FingerprintSchema = z.object({
  v: z.literal(1),
  answers: z.string().min(1).max(SHEET.questions).regex(/^[A-F\-*?]+$/),
  conf: z.array(z.number().min(0).max(1)).min(1).max(SHEET.questions),
  code: z.string().length(SHEET.codeDigits).regex(/^[0-9\-*?]+$/),
  confidence: z.number().min(0).max(1),
  ambiguous: z.number().int().min(0),
  registration: z.number().min(0).max(1),
  quality: z.enum(["ok", "low"]),
  reasons: z.array(z.string()).max(10),
  thresholds: z.object({ marked: z.number(), ambiguousBelow: z.number(), adaptive: z.boolean() }),
}).refine((fp) => fp.answers.length === fp.conf.length, { message: "answer and confidence lengths differ" });
export type FingerprintInput = z.infer<typeof FingerprintSchema>;

export function fingerprintMatchesLayout(fp: FingerprintInput, questionCount: number, choiceCount: number): boolean {
  return fp.answers.length === questionCount
    && [...fp.answers].every((answer) => !/[A-F]/.test(answer) || "ABCDEF".indexOf(answer) < choiceCount);
}

export const STAGES = ["committee_submit", "control_receive", "grading_receive"] as const;
export type Stage = (typeof STAGES)[number];

const publicKeys = () => {
  const keys = getBundledPublicKeys();
  if (!Object.keys(keys).length) throw new Error("No public QR verification keys are configured");
  return keys;
};
export const mismatchK = (examK: number | null) => examK ?? (process.env.MISMATCH_K ? Number(process.env.MISMATCH_K) : COMPARE.defaultK);

export async function raiseFlag(q: Queryable, f: { exam_id: string; sheet_id?: string | null; committee_id?: string | null; type: string; severity: "low" | "medium" | "high"; details?: object; by?: string }) {
  const id = randomUUID();
  await q.query(
    `INSERT INTO flags(id, exam_id, sheet_id, committee_id, type, severity, details, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
    [id, f.exam_id, f.sheet_id ?? null, f.committee_id ?? null, f.type, f.severity, JSON.stringify(f.details ?? {}), f.by ?? null]);
  return id;
}

/** Append an event to the exam's hash chain. Locks the exam row so concurrent writers serialise. */
export async function appendEvent(q: Queryable, e: { exam_id: string; sheet_id: string; stage: string; actor_id: string; committee_id: string | null; payload: Record<string, unknown> }): Promise<ChainEvent> {
  await q.query("SELECT id FROM exams WHERE id=$1 FOR UPDATE", [e.exam_id]);
  const last = await q.query<Row>("SELECT hash FROM custody_events WHERE exam_id=$1 ORDER BY seq DESC LIMIT 1", [e.exam_id]);
  const ev = makeEvent(last[0]?.hash ?? GENESIS_HASH, { id: randomUUID(), ts: new Date().toISOString(), ...e });
  await q.query(
    `INSERT INTO custody_events(id, exam_id, sheet_id, stage, actor_id, committee_id, ts, payload, prev_hash, hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)`,
    [ev.id, ev.exam_id, ev.sheet_id, ev.stage, ev.actor_id, ev.committee_id, ev.ts, JSON.stringify(ev.payload), ev.prev_hash, ev.hash]);
  return ev;
}

export async function loadChain(q: Queryable, examId: string): Promise<ChainEvent[]> {
  const rows = await q.query<Row>("SELECT id, exam_id, sheet_id, stage, actor_id, committee_id, ts, payload, prev_hash, hash FROM custody_events WHERE exam_id=$1 ORDER BY seq", [examId]);
  return rows.map((r) => ({ ...r, payload: typeof r.payload === "string" ? JSON.parse(r.payload) : r.payload }) as ChainEvent);
}
export async function verifyExamChain(q: Queryable, examId: string) {
  return verifyChain(await loadChain(q, examId));
}

async function saveImage(q: Queryable, image: { mime: string; data: Uint8Array } | null): Promise<string | null> {
  if (!image) return null;
  const id = randomUUID();
  await q.query("INSERT INTO images(id, mime, data) VALUES ($1,$2,$3)", [id, image.mime, image.data]);
  return id;
}

async function saveFingerprint(q: Queryable, sheetId: string, stage: Stage, fp: FingerprintInput, imageId: string | null) {
  const attempt = ((await q.query<Row>("SELECT count(*)::int AS n FROM fingerprints WHERE sheet_id=$1 AND stage=$2", [sheetId, stage]))[0].n as number) + 1;
  const id = randomUUID();
  const hash = fingerprintHash(fp);
  await q.query(
    `INSERT INTO fingerprints(id, sheet_id, stage, attempt, answers_vector, fingerprint_hash, code_digits, confidence, image_ref) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)`,
    [id, sheetId, stage, attempt, JSON.stringify({ a: fp.answers, c: fp.conf, q: fp.quality, ambiguous: fp.ambiguous }), hash, fp.code, fp.confidence, imageId]);
  return { id, hash, attempt };
}

// ---------------------------------------------------------------------------------------------
// Bind
// ---------------------------------------------------------------------------------------------
export const BindSchema = z.object({
  clientId: z.string().min(8).max(64),
  payload: z.string().max(300),
  studentCode: z.string().regex(/^\d{8}$/),
  studentName: z.string().trim().min(2).max(120),
  scannedAt: z.string().datetime().optional(),
});

export type ActionResult = { ok: boolean; code: string; flag?: string; [k: string]: unknown };

function observerCommittee(u: SessionUser): { committee: string; exam: string } {
  if ((u.role !== "observer" && u.role !== "committee_head") || !u.committee_id || !u.exam_id) throw new HttpError(403, "forbidden");
  return { committee: u.committee_id, exam: u.exam_id };
}

export async function bindSheet(q: Queryable, u: SessionUser, input: z.infer<typeof BindSchema>): Promise<ActionResult> {
  const replay = await replayOfflineEvent(q, u, {
    clientEventId: input.clientId,
    examId: u.exam_id,
    committeeId: u.committee_id,
    eventType: "bind",
    payload: { payload: input.payload, studentCode: input.studentCode },
  });
  if (replay) return replay as ActionResult;
  const { committee, exam } = observerCommittee(u);
  const dup = await q.query<Row>("SELECT sheet_id FROM bindings WHERE client_id=$1", [input.clientId]);
  if (dup.length) return { ok: true, code: "already_synced" };

  const v = await verifyPayload(input.payload, publicKeys());
  if (!v.valid) {
    const flag = await raiseFlag(q, { exam_id: exam, committee_id: committee, type: "forged_signature", severity: "high", details: { reason: v.reason, payload_prefix: input.payload.slice(0, 24), client_id: input.clientId }, by: u.id });
    return { ok: false, code: "forged", reason: v.reason, flag };
  }
  const sheet = (await q.query<Row>("SELECT id, exam_id, serial, layout_id, committee_id FROM sheets WHERE serial=$1", [v.serial]))[0];
  if (!sheet) {
    const flag = await raiseFlag(q, { exam_id: exam, committee_id: committee, type: "unknown_serial", severity: "high", details: { serial: v.serial }, by: u.id });
    return { ok: false, code: "unknown_serial", flag };
  }
  if ((await q.query<Row>("SELECT status,voided_at FROM sheets WHERE id=$1", [sheet.id]))[0]?.voided_at) {
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "voided_sheet", severity: "high", details: { serial: v.serial }, by: u.id });
    return { ok: false, code: "voided_sheet", flag };
  }
  if (sheet.exam_id !== exam) {
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "wrong_exam", severity: "high", details: { serial: v.serial }, by: u.id });
    return { ok: false, code: "wrong_exam", flag };
  }
  if (sheet.committee_id !== committee) {
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "wrong_committee", severity: "high", details: { serial: v.serial, sheet_committee: sheet.committee_id }, by: u.id });
    return { ok: false, code: "wrong_committee", flag };
  }
  if (v.layoutId && v.layoutId !== sheet.layout_id) {
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "layout_mismatch", severity: "high", details: { serial: v.serial }, by: u.id });
    return { ok: false, code: "layout_mismatch", flag };
  }
  const existing = (await q.query<Row>("SELECT student_code, committee_id FROM bindings WHERE sheet_id=$1", [sheet.id]))[0];
  if (existing) {
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "duplicate_binding", severity: "high", details: { serial: v.serial, bound_in_committee: existing.committee_id, same_student_code: existing.student_code === input.studentCode }, by: u.id });
    return { ok: false, code: "already_bound", flag };
  }
  const sameStudent = await q.query<Row>(
    "SELECT b.sheet_id FROM bindings b JOIN sheets s ON s.id=b.sheet_id WHERE s.exam_id=$1 AND b.student_code=$2", [exam, input.studentCode]);
  let flag: string | undefined;
  if (sameStudent.length) {
    flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "duplicate_student", severity: "medium", details: { serial: v.serial, student_code: input.studentCode }, by: u.id });
  }
  await q.query(
    `INSERT INTO bindings(id, sheet_id, student_code, student_name_enc, committee_id, observer_id, client_id, scanned_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [randomUUID(), sheet.id, input.studentCode, encryptPii(input.studentName), committee, u.id, input.clientId, input.scannedAt ?? null]);
  await q.query("UPDATE sheets SET status='bound' WHERE id=$1", [sheet.id]);
  await appendEvent(q, { exam_id: exam, sheet_id: sheet.id, stage: "bound", actor_id: u.id, committee_id: committee, payload: { client_id: input.clientId, student_code: input.studentCode, scanned_at: input.scannedAt ?? null } });
  await storeOfflineEvent(q, u, {
    clientEventId: input.clientId,
    examId: exam,
    committeeId: committee,
    eventType: "bind",
    payload: { serial: v.serial, studentCode: input.studentCode },
    result: { ok: true, code: "bound", serial: v.serial, flag },
  });
  return { ok: true, code: "bound", serial: v.serial, flag };
}

// ---------------------------------------------------------------------------------------------
// Submit (committee_submit): observer photographs the filled sheet
// ---------------------------------------------------------------------------------------------
export const SubmitSchema = z.object({ clientId: z.string().min(8).max(64), payload: z.string().max(300), fingerprint: FingerprintSchema });

export async function submitSheet(q: Queryable, u: SessionUser, input: z.infer<typeof SubmitSchema>, image: { mime: string; data: Uint8Array } | null): Promise<ActionResult> {
  const replay = await replayOfflineEvent(q, u, {
    clientEventId: input.clientId,
    examId: u.exam_id,
    committeeId: u.committee_id,
    eventType: "submit",
    payload: { payload: input.payload },
  });
  if (replay) return replay as ActionResult;
  const { committee, exam } = observerCommittee(u);
  const v = await verifyPayload(input.payload, publicKeys());
  if (!v.valid) {
    const flag = await raiseFlag(q, { exam_id: exam, committee_id: committee, type: "forged_signature", severity: "high", details: { reason: v.reason, stage: "committee_submit" }, by: u.id });
    return { ok: false, code: "forged", flag };
  }
  const sheet = (await q.query<Row>(
    `SELECT s.id, s.exam_id, s.layout_id, s.status, s.voided_at, l.question_count, l.choice_count
       FROM sheets s JOIN sheet_layouts l ON l.id=s.layout_id WHERE s.serial=$1`,
    [v.serial],
  ))[0];
  const binding = sheet ? (await q.query<Row>("SELECT * FROM bindings WHERE sheet_id=$1", [sheet.id]))[0] : null;
  if (!sheet || !binding) {
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet?.id, committee_id: committee, type: "not_bound", severity: "high", details: { serial: v.serial }, by: u.id });
    return { ok: false, code: "not_bound", flag };
  }
  if (sheet.voided_at) {
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "voided_sheet", severity: "high", details: { serial: v.serial, stage: "committee_submit" }, by: u.id });
    return { ok: false, code: "voided_sheet", flag };
  }
  if ((v.layoutId && v.layoutId !== sheet.layout_id) || !fingerprintMatchesLayout(input.fingerprint, Number(sheet.question_count), Number(sheet.choice_count))) {
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "layout_mismatch", severity: "high", details: { serial: v.serial }, by: u.id });
    return { ok: false, code: "layout_mismatch", flag };
  }
  if (binding.committee_id !== committee) {
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "wrong_committee", severity: "high", details: { serial: v.serial, bound_committee: binding.committee_id }, by: u.id });
    return { ok: false, code: "wrong_committee", flag };
  }
  const prev = (await q.query<Row>("SELECT payload FROM custody_events WHERE sheet_id=$1 AND stage='committee_submit'", [sheet.id]));
  if (prev.length) {
    const sameReq = prev.some((p) => (typeof p.payload === "string" ? JSON.parse(p.payload) : p.payload).client_id === input.clientId);
    if (sameReq) return { ok: true, code: "already_synced" };
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "duplicate_scan", severity: "medium", details: { serial: v.serial, stage: "committee_submit" }, by: u.id });
    return { ok: false, code: "duplicate_scan", flag };
  }
  const fp = input.fingerprint;
  if (fp.quality === "low") {
    const flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "low_quality", severity: "low", details: { stage: "committee_submit", reasons: fp.reasons }, by: u.id });
    return { ok: false, code: "low_quality", flag };
  }
  const imageId = await saveImage(q, image);
  const saved = await saveFingerprint(q, sheet.id, "committee_submit", fp, imageId);
  let flag: string | undefined;
  if (codeMatchesTyped(fp.code, binding.student_code) === "differs") {
    flag = await raiseFlag(q, { exam_id: exam, sheet_id: sheet.id, committee_id: committee, type: "code_mismatch", severity: "medium", details: { read: fp.code, typed: binding.student_code }, by: u.id });
  }
  await appendEvent(q, { exam_id: exam, sheet_id: sheet.id, stage: "committee_submit", actor_id: u.id, committee_id: committee, payload: { client_id: input.clientId, fingerprint_hash: saved.hash, fingerprint_id: saved.id, image_id: imageId, confidence: fp.confidence } });
  await q.query("UPDATE sheets SET status='submitted' WHERE id=$1", [sheet.id]);
  const token = randomBytes(16).toString("base64url");
  await q.query(
    `INSERT INTO receipts(sheet_id, token, committee_id, scope_node_id)
     SELECT $1,$2,$3,org_node_id FROM committees WHERE id=$3
     ON CONFLICT DO NOTHING`,
    [sheet.id, token, binding.committee_id],
  );
  await storeOfflineEvent(q, u, {
    clientEventId: input.clientId,
    examId: exam,
    committeeId: committee,
    eventType: "submit",
    payload: { serial: v.serial },
    result: { ok: true, code: "submitted", serial: v.serial, receipt: token, flag },
  });
  return { ok: true, code: "submitted", serial: v.serial, receipt: token, flag };
}

// ---------------------------------------------------------------------------------------------
// Close committee
// ---------------------------------------------------------------------------------------------
export const CloseSchema = z.object({ presentCount: z.number().int().min(0).max(2000), force: z.boolean().optional() });

export async function closeCommittee(q: Queryable, u: SessionUser, input: z.infer<typeof CloseSchema>): Promise<ActionResult> {
  const { committee, exam } = observerCommittee(u);
  if ((await q.query("SELECT 1 FROM committee_closures WHERE exam_id=$1 AND committee_id=$2", [exam, committee])).length) return { ok: false, code: "already_closed" };
  const bound = (await q.query<Row>("SELECT count(*)::int AS n FROM bindings b JOIN sheets s ON s.id=b.sheet_id WHERE s.exam_id=$1 AND b.committee_id=$2", [exam, committee]))[0].n as number;
  const submitted = (await q.query<Row>("SELECT count(DISTINCT e.sheet_id)::int AS n FROM custody_events e WHERE e.exam_id=$1 AND e.committee_id=$2 AND e.stage='committee_submit'", [exam, committee]))[0].n as number;
  const consistent = input.presentCount === bound && bound === submitted;
  if (!consistent) {
    const details = { present: input.presentCount, bound, submitted, forced: !!input.force };
    if (!input.force || u.role !== "committee_head") {
      const flag = await raiseFlag(q, { exam_id: exam, committee_id: committee, type: "count_mismatch", severity: "high", details, by: u.id });
      return { ok: false, code: "count_mismatch", present: input.presentCount, bound, submitted, flag, canForce: u.role === "committee_head" };
    }
    await raiseFlag(q, { exam_id: exam, committee_id: committee, type: "count_mismatch", severity: "high", details, by: u.id });
  }
  await q.query("INSERT INTO committee_closures(exam_id,committee_id,present_count,bound_count,submitted_count,closed_by) VALUES ($1,$2,$3,$4,$5,$6)", [exam, committee, input.presentCount, bound, submitted, u.id]);
  return { ok: true, code: "closed", present: input.presentCount, bound, submitted };
}

// ---------------------------------------------------------------------------------------------
// Receive at control / grading
// ---------------------------------------------------------------------------------------------
export const ReceiveSchema = z.object({ clientId: z.string().min(8).max(128).optional(), payload: z.string().max(300), fingerprint: FingerprintSchema });
const PRIOR: Record<string, Stage> = { control_receive: "committee_submit", grading_receive: "control_receive" };

export async function receiveSheet(q: Queryable, u: SessionUser, stage: "control_receive" | "grading_receive", input: z.infer<typeof ReceiveSchema>, image: { mime: string; data: Uint8Array } | null): Promise<ActionResult> {
  if (input.clientId) {
    const replay = await replayOfflineEvent(q, u, {
      clientEventId: input.clientId,
      examId: u.exam_id,
      committeeId: u.committee_id,
      eventType: stage,
      payload: { payload: input.payload },
    });
    if (replay) return replay as ActionResult;
  }
  const need = stage === "control_receive" ? "control" : "grader";
  if (u.role !== need) throw new HttpError(403, "forbidden");
  const v = await verifyPayload(input.payload, publicKeys());
  const examGuess = (await q.query<Row>("SELECT id FROM exams ORDER BY created_at LIMIT 1"))[0]?.id as string;
  if (!v.valid) {
    const flag = await raiseFlag(q, { exam_id: examGuess, type: "forged_signature", severity: "high", details: { reason: v.reason, stage }, by: u.id });
    return { ok: false, code: "forged", flag };
  }
  const sheet = (await q.query<Row>(
    `SELECT s.id, s.exam_id, s.layout_id, s.voided_at, l.question_count, l.choice_count, l.essay_count, l.answer_key, e.mismatch_k
       FROM sheets s JOIN exams e ON e.id=s.exam_id JOIN sheet_layouts l ON l.id=s.layout_id
      WHERE s.serial=$1`,
    [v.serial],
  ))[0];
  if (!sheet) {
    const flag = await raiseFlag(q, { exam_id: examGuess, type: "unknown_serial", severity: "high", details: { serial: v.serial, stage }, by: u.id });
    return { ok: false, code: "unknown_serial", flag };
  }
  if (sheet.voided_at) {
    const flag = await raiseFlag(q, { exam_id: sheet.exam_id, sheet_id: sheet.id, type: "voided_sheet", severity: "high", details: { serial: v.serial, stage }, by: u.id });
    return { ok: false, code: "voided_sheet", flag };
  }
  if ((v.layoutId && v.layoutId !== sheet.layout_id) || !fingerprintMatchesLayout(input.fingerprint, Number(sheet.question_count), Number(sheet.choice_count))) {
    const flag = await raiseFlag(q, { exam_id: sheet.exam_id, sheet_id: sheet.id, type: "layout_mismatch", severity: "high", details: { serial: v.serial, stage }, by: u.id });
    return { ok: false, code: "layout_mismatch", flag };
  }
  const binding = (await q.query<Row>("SELECT * FROM bindings WHERE sheet_id=$1", [sheet.id]))[0];
  const events = await q.query<Row>("SELECT stage, payload FROM custody_events WHERE sheet_id=$1 ORDER BY seq", [sheet.id]);
  const pj = (r: Row) => (typeof r.payload === "string" ? JSON.parse(r.payload) : r.payload);
  const hasPrior = events.some((e) => e.stage === PRIOR[stage]);
  if (!binding || !hasPrior) {
    const flag = await raiseFlag(q, { exam_id: sheet.exam_id, sheet_id: sheet.id, committee_id: binding?.committee_id, type: "out_of_order", severity: "high", details: { serial: v.serial, stage, missing: PRIOR[stage] }, by: u.id });
    return { ok: false, code: "out_of_order", flag };
  }
  const here = events.filter((e) => e.stage === stage).map(pj);
  if (here.some((p) => p.result === "match")) {
    const flag = await raiseFlag(q, { exam_id: sheet.exam_id, sheet_id: sheet.id, committee_id: binding.committee_id, type: "duplicate_scan", severity: "medium", details: { serial: v.serial, stage }, by: u.id });
    return { ok: false, code: "duplicate_scan", flag };
  }
  const fp = input.fingerprint;
  if (fp.quality === "low") {
    const flag = await raiseFlag(q, { exam_id: sheet.exam_id, sheet_id: sheet.id, committee_id: binding.committee_id, type: "low_quality", severity: "low", details: { stage, reasons: fp.reasons }, by: u.id });
    return { ok: false, code: "low_quality", rescan: true, flag };
  }
  const baseRow = (await q.query<Row>("SELECT answers_vector, code_digits FROM fingerprints WHERE sheet_id=$1 AND stage='committee_submit' ORDER BY attempt DESC LIMIT 1", [sheet.id]))[0];
  const bv = typeof baseRow.answers_vector === "string" ? JSON.parse(baseRow.answers_vector) : baseRow.answers_vector;
  const k = mismatchK(sheet.mismatch_k);
  const cmp = compareFingerprints({ answers: bv.a, conf: bv.c, code: baseRow.code_digits }, fp, k);
  const typed = codeMatchesTyped(fp.code, binding.student_code);
  const mismatch = cmp.mismatch || typed === "differs";
  const imageId = await saveImage(q, image);
  const saved = await saveFingerprint(q, sheet.id, stage, fp, imageId);
  const result = mismatch ? "mismatch" : "match";
  let flag: string | undefined;
  if (mismatch) {
    flag = await raiseFlag(q, { exam_id: sheet.exam_id, sheet_id: sheet.id, committee_id: binding.committee_id, type: "mismatch", severity: "high", details: { serial: v.serial, stage, diffs: cmp.confidentDiffs.slice(0, 20), diff_count: cmp.confidentDiffs.length, k, code_vs_baseline: cmp.codeStatus, code_vs_typed: typed, attempt: saved.attempt }, by: u.id });
  }
  await appendEvent(q, { exam_id: sheet.exam_id, sheet_id: sheet.id, stage, actor_id: u.id, committee_id: binding.committee_id, payload: { result, attempt: saved.attempt, fingerprint_hash: saved.hash, fingerprint_id: saved.id, image_id: imageId, diff_count: cmp.confidentDiffs.length, k } });
  await q.query("UPDATE sheets SET status=$2 WHERE id=$1", [sheet.id, mismatch ? "disputed" : stage === "control_receive" ? "control_received" : "grading_received"]);
  let grade: { score: number; total: number; essayCount: number } | undefined;
  if (!mismatch && stage === "grading_receive" && sheet.answer_key) {
    const key = sheet.answer_key as string;
    let score = 0;
    const detail: string[] = [];
    for (let i = 0; i < key.length; i++) { const ok = fp.answers[i] === key[i]; if (ok) score++; detail.push(ok ? "1" : "0"); }
    await q.query(`INSERT INTO grades(sheet_id, score, total, details, graded_by) VALUES ($1,$2,$3,$4::jsonb,$5) ON CONFLICT (sheet_id) DO UPDATE SET score=$2,total=$3,details=$4::jsonb,graded_by=$5`, [sheet.id, score, key.length, JSON.stringify({ marks: detail.join(""), essayCount: Number(sheet.essay_count) }), u.id]);
    grade = { score, total: key.length, essayCount: Number(sheet.essay_count) };
  }
  const actionResult: ActionResult = { ok: !mismatch, code: result, serial: v.serial, diffs: cmp.confidentDiffs.slice(0, 20), diffCount: cmp.confidentDiffs.length, uncertain: cmp.uncertainDiffs, k, codeVsTyped: typed, flag, grade, rescanAllowed: mismatch };
  if (input.clientId) {
    await storeOfflineEvent(q, u, {
      clientEventId: input.clientId,
      examId: sheet.exam_id,
      committeeId: binding.committee_id,
      eventType: stage,
      payload: { serial: v.serial, stage },
      result: actionResult,
    });
  }
  return actionResult;
}
