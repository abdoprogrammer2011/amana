"use client";
import { localDb, type QueueItem } from "./db";
import { parsePayload } from "@/lib/crypto/sign";

/**
 * Flush the offline queue in order. Definitive server answers (accepted, or rejected with a flag) leave the
 * queue and are kept in `outcomes`; network errors, 401 and 5xx stop the run so it retries later.
 */
export async function flushQueue(): Promise<{ sent: number; left: number; stoppedBy?: string }> {
  let sent = 0;
  const items = await localDb.queue.orderBy("createdAt").toArray();
  for (const it of items) {
    let res: Response;
    try { res = await send(it); } catch { return { sent, left: await localDb.queue.count(), stoppedBy: "network" }; }
    if (res.status === 401 || res.status >= 500) return { sent, left: await localDb.queue.count(), stoppedBy: String(res.status) };
    const body = await res.json().catch(() => ({} as Record<string, unknown>));
    const p = parsePayload(it.payload);
    await localDb.outcomes.put({ clientId: it.clientId, kind: it.kind, serial: p.ok ? p.serial : "?", ok: !!body.ok, code: String(body.code ?? body.error ?? res.status), at: Date.now(), flag: body.flag as string | undefined });
    if (it.kind === "submit" && body.ok) await localDb.bindings.update(p.ok ? p.serial : "", { submitted: true });
    await localDb.queue.delete(it.clientId);
    sent++;
  }
  return { sent, left: 0 };
}

function send(it: QueueItem): Promise<Response> {
  if (it.kind === "bind") {
    return fetch("/api/observer/bind", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: it.clientId, payload: it.payload, studentCode: it.studentCode, studentName: it.studentName, scannedAt: it.scannedAt }) });
  }
  const fd = new FormData();
  fd.set("data", JSON.stringify({ clientId: it.clientId, payload: it.payload, fingerprint: it.fingerprint }));
  if (it.image) fd.set("image", it.image, "sheet.jpg");
  return fetch("/api/observer/submit", { method: "POST", body: fd });
}

/** Ask the service worker for a background sync when the browser supports it (Chromium); otherwise the page flushes on `online`. */
export async function requestBackgroundSync() {
  try {
    const reg = await navigator.serviceWorker?.ready;
    // @ts-expect-error SyncManager is not in the DOM lib
    if (reg?.sync) await reg.sync.register("amana-flush");
  } catch { /* unsupported: fall back to online event */ }
}
