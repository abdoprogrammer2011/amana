import { randomUUID } from "node:crypto";
import type { Queryable, Row } from "./db";
import type { SessionUser } from "./auth";

export async function replayOfflineEvent(
  q: Queryable,
  user: SessionUser,
  input: { clientEventId: string; examId?: string | null; committeeId?: string | null; eventType: string; payload: object },
) {
  if (!/^[-A-Za-z0-9_.:]{8,128}$/.test(input.clientEventId)) {
    return { ok: false as const, code: "invalid_client_event_id" };
  }
  const existing = (await q.query<Row>(
    "SELECT id,result FROM offline_event_log WHERE client_event_id=$1",
    [input.clientEventId],
  ))[0];
  if (existing) {
    return {
      ok: true as const,
      code: "already_synced",
      result: typeof existing.result === "string" ? JSON.parse(existing.result) : existing.result,
    };
  }
  return null;
}

export async function storeOfflineEvent(
  q: Queryable,
  user: SessionUser,
  input: { clientEventId: string; examId?: string | null; committeeId?: string | null; eventType: string; payload: object; result: object },
) {
  await q.query(
    `INSERT INTO offline_event_log(id,client_event_id,actor_id,exam_id,committee_id,event_type,payload,result)
     VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)
     ON CONFLICT(client_event_id) DO NOTHING`,
    [randomUUID(), input.clientEventId, user.id, input.examId ?? null, input.committeeId ?? null,
      input.eventType, JSON.stringify(input.payload), JSON.stringify(input.result)],
  );
}
