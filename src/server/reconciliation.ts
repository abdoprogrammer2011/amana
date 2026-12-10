import { randomUUID } from "node:crypto";
import { HttpError } from "./auth";
import type { Queryable, Row } from "./db";

export async function recordDistribution(
  q: Queryable,
  input: { requestId: string; examId: string; committeeId: string; quantity: number; actorId: string },
) {
  const priorResult = async () => {
    const prior = (await q.query<Row>(
      `SELECT quantity FROM committee_distribution_events
        WHERE exam_id=$1 AND committee_id=$2 AND request_id=$3`,
      [input.examId, input.committeeId, input.requestId],
    ))[0];
    if (!prior) return null;
    if (Number(prior.quantity) !== input.quantity) throw new HttpError(409, "distribution_request_conflict");
    const total = (await q.query<Row>(
      "SELECT coalesce(sum(quantity),0)::int AS distributed FROM committee_distribution_events WHERE exam_id=$1 AND committee_id=$2",
      [input.examId, input.committeeId],
    ))[0];
    return { alreadyRecorded: true, distributed: Number(total.distributed) };
  };
  const prior = await priorResult();
  if (prior) return prior;

  const committee = (await q.query<Row>(
    "SELECT committee_id AS id FROM exam_committees WHERE committee_id=$1 AND exam_id=$2 FOR UPDATE",
    [input.committeeId, input.examId],
  ))[0];
  if (!committee) throw new HttpError(404, "committee_not_found");

  const concurrentPrior = await priorResult();
  if (concurrentPrior) return concurrentPrior;

  const counts = (await q.query<Row>(
    `SELECT
       (SELECT count(*)::int FROM sheets WHERE committee_id=$1 AND exam_id=$2) AS issued,
       (SELECT coalesce(sum(quantity),0)::int FROM committee_distribution_events WHERE committee_id=$1 AND exam_id=$2) AS distributed`,
    [input.committeeId, input.examId],
  ))[0];
  const issued = Number(counts.issued);
  const distributed = Number(counts.distributed);
  if (distributed + input.quantity > issued) {
    throw new HttpError(409, "distribution_exceeds_issued", { issued, distributed, requested: input.quantity });
  }

  await q.query(
    `INSERT INTO committee_distribution_events(id,request_id,exam_id,committee_id,quantity,distributed_by)
     VALUES($1,$2,$3,$4,$5,$6)`,
    [randomUUID(), input.requestId, input.examId, input.committeeId, input.quantity, input.actorId],
  );
  return { alreadyRecorded: false, distributed: distributed + input.quantity };
}

const SUMMARY_CTE = `
  WITH printed AS (
    SELECT committee_id, count(*)::int AS printed
      FROM sheets WHERE exam_id=$1 GROUP BY committee_id
  ),
  distributed AS (
    SELECT committee_id, sum(quantity)::int AS distributed
      FROM committee_distribution_events WHERE exam_id=$1 GROUP BY committee_id
  ),
  custody AS (
    SELECT committee_id,
      count(DISTINCT sheet_id) FILTER (WHERE stage='committee_submit')::int AS submitted,
      count(DISTINCT sheet_id) FILTER (WHERE stage='control_receive' AND payload->>'result'='match')::int AS received_control,
      count(DISTINCT sheet_id) FILTER (WHERE stage='grading_receive' AND payload->>'result'='match')::int AS received_grading,
      count(*)::int AS event_count
    FROM custody_events WHERE exam_id=$1 GROUP BY committee_id
  ),
  summary AS (
    SELECT c.id, c.name,
      coalesce(p.printed,0)::int AS printed,
      coalesce(d.distributed,0)::int AS distributed,
      coalesce(x.submitted,0)::int AS submitted,
      coalesce(x.received_control,0)::int AS received_control,
      coalesce(x.received_grading,0)::int AS received_grading,
      coalesce(x.event_count,0)::int AS event_count,
      ($2::timestamptz IS NOT NULL AND now()>$2::timestamptz AND coalesce(x.event_count,0)=0) AS silent
    FROM exam_committees ec
    JOIN committees c ON c.id=ec.committee_id
    LEFT JOIN printed p ON p.committee_id=c.id
    LEFT JOIN distributed d ON d.committee_id=c.id
    LEFT JOIN custody x ON x.committee_id=c.id
    WHERE ec.exam_id=$1
  )`;

export async function getCommitteeReconciliation(
  q: Queryable,
  examId: string,
  deadline: string | null,
  page: number,
  pageSize: number,
) {
  const params = [examId, deadline];
  const total = (await q.query<Row>(
    `${SUMMARY_CTE} SELECT count(*)::int AS count,
      coalesce(sum(printed),0)::int AS printed,
      coalesce(sum(distributed),0)::int AS distributed,
      coalesce(sum(submitted),0)::int AS submitted,
      coalesce(sum(received_control),0)::int AS received_control,
      coalesce(sum(received_grading),0)::int AS received_grading,
      count(*) FILTER (WHERE silent)::int AS silent_committees
     FROM summary`,
    params,
  ))[0];
  const committees = await q.query<Row>(
    `${SUMMARY_CTE} SELECT * FROM summary ORDER BY name,id LIMIT $3 OFFSET $4`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  return {
    total,
    committees,
    pageCount: Math.ceil(Number(total.count) / pageSize),
  };
}
