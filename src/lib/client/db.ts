"use client";
import Dexie, { type Table } from "dexie";
import type { Fingerprint } from "@/lib/vision/types";

export type QueueItem =
  | { clientId: string; kind: "bind"; createdAt: number; payload: string; studentCode: string; studentName: string; scannedAt: string }
  | { clientId: string; kind: "submit"; createdAt: number; payload: string; fingerprint: Fingerprint; image: Blob | null };
export type Outcome = { clientId: string; kind: string; serial: string; ok: boolean; code: string; at: number; flag?: string };
export type LocalBinding = { serial: string; studentCode: string; submitted: boolean; at: number };

class AmanaDb extends Dexie {
  queue!: Table<QueueItem, string>;
  outcomes!: Table<Outcome, string>;
  bindings!: Table<LocalBinding, string>;
  meta!: Table<{ key: string; value: unknown }, string>;
  constructor() {
    super("amana");
    this.version(1).stores({ queue: "clientId, kind, createdAt", outcomes: "clientId, at", bindings: "serial", meta: "key" });
    // v2: index `at` on bindings (needed for orderBy). Existing data is kept.
    this.version(2).stores({ queue: "clientId, kind, createdAt", outcomes: "clientId, at", bindings: "serial, at", meta: "key" });
  }
}
export const localDb = new AmanaDb();
export const newClientId = () => "c-" + crypto.randomUUID();
