import JSZip from "jszip";
import { randomUUID } from "node:crypto";
import { loadSigningKeyRing, makeVersionedPayload } from "@/lib/crypto/server-keys";
import { buildSheetsPdf } from "@/server/sheets-pdf";
import { buildLayoutManifest, type ChoiceStyle, type SheetLayout } from "@/config/sheet";
import type { Queryable, Row } from "@/server/db";
import { HttpError } from "@/server/auth";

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
  const parsedManifest = r.manifest
    ? typeof r.manifest === "string" ? JSON.parse(r.manifest) : r.manifest
    : undefined;
  const manifest = parsedManifest?.marks ? parsedManifest : buildLayoutManifest(config, id);
  return { ...config, id, manifest };
}

export async function auditPrint(
  q: Queryable,
  input: { actorId: string; actorRole: string; action: string; scope?: string; examId: string; committeeId?: string | null; details: object },
) {
  await q.query(
    `INSERT INTO admin_audit_log(id,actor_id,actor_role,action,scope,exam_id,committee_id,details)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
    [randomUUID(), input.actorId, input.actorRole, input.action, input.scope ?? null, input.examId, input.committeeId ?? null, JSON.stringify(input.details)],
  );
}

async function committeePdf(q: Queryable, examId: string, committeeId: string) {
  const committee = (await q.query<Row>(
    `SELECT c.id,c.name,e.name AS exam_name
       FROM committees c
       JOIN exam_committees ec ON ec.committee_id=c.id AND ec.exam_id=$2
       JOIN exams e ON e.id=ec.exam_id
      WHERE c.id=$1`,
    [committeeId, examId],
  ))[0];
  if (!committee) throw new HttpError(404, "committee_not_found");

  const rows = await q.query<Row>(
    `SELECT s.serial,l.id AS layout_id,l.subject,l.exam_round,l.exam_year,l.question_count,
            l.choice_style,l.choice_count,l.true_false,l.answer_columns,l.essay_count,
            l.essay_lines,l.demo_watermark,l.manifest
       FROM sheets s JOIN sheet_layouts l ON l.id=s.layout_id
      WHERE s.exam_id=$1 AND s.committee_id=$2
      ORDER BY s.serial`,
    [examId, committeeId],
  );
  if (!rows.length) throw new HttpError(404, "no_sheets");

  const signingKeys = loadSigningKeyRing();
  const items = rows.map((row) => {
    const layout = layoutFromRow({ ...row, id: row.layout_id });
    return {
      serial: String(row.serial),
      payload: makeVersionedPayload(signingKeys.activePrivateKey, signingKeys.activeKeyId, String(row.serial), layout.id),
      essayPayloads: Array.from({ length: layout.essayCount }, (_, index) =>
        makeVersionedPayload(signingKeys.activePrivateKey, signingKeys.activeKeyId, String(row.serial), layout.id, { number: index + 1, total: layout.essayCount })),
      layout,
    };
  });
  const pdf = await buildSheetsPdf(items, String(committee.exam_name));
  const safeName = String(committee.name).replace(/[\\/:*?"<>|]/g, "-").trim() || committeeId;
  return {
    filename: `amman-sheet-${committeeId}-${safeName}.pdf`,
    data: pdf,
  };
}

export async function processPrintJob(q: Queryable, job: Row) {
  await q.query(
    `UPDATE print_jobs SET status='running',started_at=coalesce(started_at,now()),
                         updated_at=now(),progress=5,error=NULL WHERE id=$1`,
    [job.id],
  );
  try {
    if (job.kind === "committee_pdf") {
      const artifact = await committeePdf(q, String(job.exam_id), String(job.committee_id));
      await q.query(
        `INSERT INTO print_artifacts(id,job_id,mime_type,filename,data,size_bytes)
         VALUES($1,$2,'application/pdf',$3,$4,$5)
         ON CONFLICT(job_id) DO UPDATE SET filename=excluded.filename,data=excluded.data,size_bytes=excluded.size_bytes`,
        [randomUUID(), job.id, artifact.filename, Buffer.from(artifact.data), artifact.data.length],
      );
      await q.query(
        `UPDATE print_jobs SET status='completed',progress=100,completed_items=1,total_items=1,
                              completed_at=now(),updated_at=now() WHERE id=$1`,
        [job.id],
      );
      return;
    }

    const committees = await q.query<Row>(
      `SELECT c.id,c.name FROM committees c
       JOIN exam_committees ec ON ec.committee_id=c.id AND ec.exam_id=$1
       WHERE ec.exam_id=$1
         AND c.org_node_id IN (
           SELECT descendant_id FROM org_node_closure
           WHERE ancestor_id=$2
         )
       ORDER BY c.name`,
      [job.exam_id, job.venue_node_id],
    );
    if (!committees.length) throw new HttpError(404, "no_committees");

    const zip = new JSZip();
    for (let index = 0; index < committees.length; index++) {
      const committee = committees[index];
      try {
        const artifact = await committeePdf(q, String(job.exam_id), String(committee.id));
        zip.file(artifact.filename, Buffer.from(artifact.data));
      } catch (error) {
        if (!(error instanceof HttpError && error.message === "no_sheets")) throw error;
      }
      const completed = index + 1;
      await q.query(
        `UPDATE print_jobs SET completed_items=$2,
                              progress=$3,
                              updated_at=now()
           WHERE id=$1`,
        [job.id, completed, Math.round(5 + (completed / committees.length) * 90)],
      );
    }
    const generated = await zip.generateAsync({ type: "uint8array" });
    const filename = `amana-venue-${job.venue_node_id}.zip`;
    await q.query(
      `INSERT INTO print_artifacts(id,job_id,mime_type,filename,data,size_bytes)
       VALUES($1,$2,'application/zip',$3,$4,$5)
       ON CONFLICT(job_id) DO UPDATE SET filename=excluded.filename,data=excluded.data,size_bytes=excluded.size_bytes`,
      [randomUUID(), job.id, filename, Buffer.from(generated), generated.length],
    );
    await q.query(
      `UPDATE print_jobs SET status='completed',progress=100,completed_items=$2,total_items=$2,
                            completed_at=now(),updated_at=now() WHERE id=$1`,
      [job.id, committees.length],
    );
  } catch (error) {
    await q.query(
      `UPDATE print_jobs SET status='failed',progress=0,error=$2,updated_at=now() WHERE id=$1`,
      [job.id, error instanceof Error ? error.message : "print_failed"],
    );
  }
}
