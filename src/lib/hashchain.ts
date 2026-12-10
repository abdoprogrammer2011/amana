/** Hash-chained custody events: hash = SHA-256(prev_hash + canonical JSON of the event body). Pure and portable. */
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "./crypto/encoding";

export const GENESIS_HASH = "0".repeat(64);

export type EventBody = {
  id: string;
  exam_id: string;
  sheet_id: string;
  stage: string;
  actor_id: string;
  committee_id: string | null;
  ts: string; // ISO-8601 string, stored verbatim so recomputation is exact
  payload: Record<string, unknown>;
};
export type ChainEvent = EventBody & { prev_hash: string; hash: string };

/** JSON with sorted object keys, no whitespace. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  const o = v as Record<string, unknown>;
  return (
    "{" +
    Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k]))
      .join(",") +
    "}"
  );
}

export function computeHash(prevHash: string, body: EventBody): string {
  return toHex(sha256(new TextEncoder().encode(prevHash + canonicalJson(body))));
}

export function makeEvent(prevHash: string, body: EventBody): ChainEvent {
  return { ...body, prev_hash: prevHash, hash: computeHash(prevHash, body) };
}

export type ChainVerdict = { ok: true; count: number } | { ok: false; brokenAt: number; eventId: string; reason: "prev_hash" | "hash" };

/** Events must be given in chain order (oldest first). Detects edits, deletions, reordering. */
export function verifyChain(events: ChainEvent[]): ChainVerdict {
  let prev = GENESIS_HASH;
  for (let i = 0; i < events.length; i++) {
    const { prev_hash, hash, ...body } = events[i];
    if (prev_hash !== prev) return { ok: false, brokenAt: i, eventId: events[i].id, reason: "prev_hash" };
    if (computeHash(prev_hash, body as EventBody) !== hash) return { ok: false, brokenAt: i, eventId: events[i].id, reason: "hash" };
    prev = hash;
  }
  return { ok: true, count: events.length };
}
