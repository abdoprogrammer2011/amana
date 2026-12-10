import { randomUUID } from "node:crypto";
import { HttpError, type SessionUser } from "./auth";
import type { Queryable, Row } from "./db";
import { allocateNationalSerial } from "./serials";
import { appendEvent } from "./domain";
import { loadSigningKeyRing, makeVersionedPayload } from "@/lib/crypto/server-keys";
import { buildSheetsPdf } from "./sheets-pdf";
import { buildLayoutManifest, type ChoiceStyle, type SheetLayout } from "@/config/sheet";

function layoutFromRow(r: Row): SheetLayout {
  const config = {
    subject: String(r.subject),
    examRound: String(r.exam_round ?? "الدور الأول"),
    examYear: Number(r.exam_year ?? 2026),
    questionCount: Number(r.question_count),
    choiceStyle: r.choice_style as ChoiceStyle,
    choiceCount: Number(r.choice_count ?? 4),
    trueFalse: Boolean(r.true_false ?? false),
    columns: Number(r.answer_columns ?? 2) as 2 | 3 | 4,
    essayCount: Number(r.essay_count),
    essayLines: Number(r.essay_lines),
    demoWatermark: Boolean(r.demo_watermark ?? false),
  };
  const id = String(r.id);
  const parsed = r.manifest
    ? typeof r.manifest === "string" ? JSON.parse(r.manifest) : r.manifest
    : undefined;
  return { ...config, id, manifest: parsed?.marks ? parsed : buildLayoutManifest(config, id) };
}

export async function issueReplacement(
  q: Queryable,
  actor: SessionUser,
  input: { oldSerial: string; reason: "lost" | "damaged"; reasonNote: string },
) {
  if (!["super_admin", "admin", "committee_head", "venue_admin", "directorate_admin", "governorate_admin"].includes(actor.role)) {
    throw new HttpError(403, "replacement_role_required");
  }
  const old = (await q.query<Row>(
    `SELECT s.id,s.exam_id,s.layout_id,s.committee_id,s.status,s.voided_at,l.subject,l.exam_round,l.exam_year,
            l.question_count,l.choice_style,l.choice_count,l.true_false,l.answer_columns,l.essay_count,l.essay_lines,
            l.demo_watermark,l.manifest
       FROM sheets s JOIN sheet_layouts l ON l.id=s.layout_id
      WHERE s.serial=$1`,
    [input.oldSerial],
  ))[0];
  if (!old) throw new HttpError(404, "sheet_not_found");
  if (old.voided_at) throw new HttpError(409, "sheet_already_voided");
  if (old.status === "voided") throw new HttpError(409, "sheet_already_voided");
  if (actor.committee_id && actor.committee_id !== String(old.committee_id)) {
    throw new HttpError(403, "committee_out_of_scope");
  }

  const oldBinding = (await q.query<Row>(
    "SELECT student_code,student_name_enc,observer_id,scanned_at FROM bindings WHERE sheet_id=$1",
    [old.id],
  ))[0];

  const replacementId = randomUUID();
  const serial = await allocateNationalSerial(q, String(old.exam_id), String(old.committee_id));

  await q.query(
    "UPDATE sheets SET status='voided',voided_at=now(),void_reason=$2 WHERE id=$1",
    [old.id, input.reason],
  );
  await q.query(
    "INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id,status) VALUES($1,$2,$3,$4,$5,'issued')",
    [replacementId, serial, old.exam_id, old.layout_id, old.committee_id],
  );
  await q.query(
    `INSERT INTO sheet_replacements(id,exam_id,old_sheet_id,replacement_sheet_id,reason,reason_note,committee_id,actor_id,approved_by)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [randomUUID(), old.exam_id, old.id, replacementId, input.reason, input.reasonNote, old.committee_id, actor.id, actor.id],
  );

  if (oldBinding) {
    await q.query(
      `INSERT INTO bindings(id,sheet_id,student_code,student_name_enc,committee_id,observer_id,client_id,scanned_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), replacementId, oldBinding.student_code, oldBinding.student_name_enc, old.committee_id,
        oldBinding.observer_id, randomUUID(), oldBinding.scanned_at],
    );
    await q.query("UPDATE sheets SET status='bound' WHERE id=$1", [replacementId]);
  }

  await appendEvent(q, {
    exam_id: String(old.exam_id),
    sheet_id: String(old.id),
    stage: "sheet_voided",
    actor_id: actor.id,
    committee_id: String(old.committee_id),
    payload: { replacement_serial: serial, reason: input.reason, reason_note: input.reasonNote },
  });
  await appendEvent(q, {
    exam_id: String(old.exam_id),
    sheet_id: replacementId,
    stage: "replacement_issued",
    actor_id: actor.id,
    committee_id: String(old.committee_id),
    payload: { old_serial: input.oldSerial, reason: input.reason, bound: !!oldBinding },
  });

  const signingKeys = loadSigningKeyRing();
  const layout = layoutFromRow({ ...old, id: old.layout_id });
  const item = {
    serial,
    payload: makeVersionedPayload(signingKeys.activePrivateKey, signingKeys.activeKeyId, serial, layout.id),
    essayPayloads: Array.from({ length: layout.essayCount }, (_, index) =>
      makeVersionedPayload(signingKeys.activePrivateKey, signingKeys.activeKeyId, serial, layout.id, { number: index + 1, total: layout.essayCount })),
    layout,
  };
  const pdf = await buildSheetsPdf([item], layout.subject);
  return { oldSerial: input.oldSerial, replacementSerial: serial, reason: input.reason, pdf };
}
