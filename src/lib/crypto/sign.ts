/**
 * Sheet identity verification. Runs in the browser (offline) and on the server.
 * Payload formats:
 * legacy v1/v2 payloads and keyed v2 payloads with optional layout/page fields.
 * This file only ever handles the PUBLIC key.
 */
import * as ed from "@noble/ed25519";
import { b64uDecode } from "./encoding";

export const PAYLOAD_VERSION = "v1";
const SERIAL_RE = /^[0-9A-Za-z_-]{1,32}$/;
const KEY_ID_RE = /^k_[A-Za-z0-9_-]{1,30}$/;

export type PublicKeySet = string | Record<string, string>;

/** Public keys are embedded in the client bundle and may also include the legacy singleton key. */
export function getBundledPublicKeys(): Record<string, string> {
  const keys: Record<string, string> = {};
  const raw = process.env.NEXT_PUBLIC_AMANA_PUBLIC_KEYS;
  if (raw) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("NEXT_PUBLIC_AMANA_PUBLIC_KEYS must be a JSON object");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("NEXT_PUBLIC_AMANA_PUBLIC_KEYS must be a JSON object");
    }
    for (const [id, key] of Object.entries(parsed)) {
      if (!KEY_ID_RE.test(id) || typeof key !== "string" || !key) {
        throw new Error("NEXT_PUBLIC_AMANA_PUBLIC_KEYS contains an invalid entry");
      }
      keys[id] = key;
    }
  }
  const legacy = process.env.NEXT_PUBLIC_AMANA_PUBLIC_KEY;
  if (legacy) {
    keys.k_legacy ??= legacy;
    keys.legacy ??= legacy;
  }
  return keys;
}

export type ParsedPayload =
  | { ok: true; serial: string; keyId?: string; layoutId?: string; page?: { number: number; total: number }; signature: Uint8Array; message: string }
  | { ok: false; reason: "malformed" | "wrong_version" };

export function parsePayload(payload: string): ParsedPayload {
  if (typeof payload !== "string" || payload.length > 300) return { ok: false, reason: "malformed" };
  const parts = payload.trim().split(".");
  if (parts.length < 3 || parts.length > 6) return { ok: false, reason: "malformed" };
  const version = parts[0];
  if (!/^v\d+$/.test(version)) return { ok: false, reason: "malformed" };
  if (version !== "v1" && version !== "v2") return { ok: false, reason: "wrong_version" };

  const isLegacyV2 = version === "v2" && /^\d+$/.test(parts[1] ?? "");
  const keyId = version === "v2" && !isLegacyV2 ? parts[1] : undefined;
  const serialIndex = keyId ? 2 : 1;
  const serial = parts[serialIndex];
  if (!SERIAL_RE.test(serial ?? "")) return { ok: false, reason: "malformed" };
  if (keyId && !KEY_ID_RE.test(keyId)) return { ok: false, reason: "malformed" };
  if ((version === "v1" || isLegacyV2) && !((version === "v1" && parts.length === 3) || (isLegacyV2 && (parts.length === 4 || parts.length === 5)))) {
    return { ok: false, reason: "malformed" };
  }
  if (keyId && (parts.length < 4 || parts.length > 6)) return { ok: false, reason: "malformed" };

  const legacyLayoutId = isLegacyV2 ? parts[2] : undefined;
  const legacyPageSegment = isLegacyV2 && parts.length === 5 ? parts[3] : undefined;
  const keyedLayoutId = keyId && parts.length >= 5 ? parts[3] : undefined;
  const keyedPageSegment = keyId && parts.length === 6 ? parts[4] : undefined;
  const layoutId = legacyLayoutId ?? keyedLayoutId;
  if (layoutId !== undefined && !/^[0-9A-Za-z_-]{1,64}$/.test(layoutId)) return { ok: false, reason: "malformed" };
  const pageSegment = legacyPageSegment ?? keyedPageSegment;
  const pageMatch = pageSegment?.match(/^p([1-9]\d*)-([1-9]\d*)$/);
  if (pageSegment && (!pageMatch || Number(pageMatch[1]) > Number(pageMatch[2]) || Number(pageMatch[2]) > 100)) {
    return { ok: false, reason: "malformed" };
  }
  const page = pageMatch ? { number: Number(pageMatch[1]), total: Number(pageMatch[2]) } : undefined;
  const signatureIndex = parts.length - 1;
  const sigB64 = parts[signatureIndex];
  let signature: Uint8Array;
  try {
    signature = b64uDecode(sigB64);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (signature.length !== 64) return { ok: false, reason: "malformed" };
  const message = keyId
    ? parts.slice(0, -1).join(".")
    : layoutId
      ? `${version}.${serial}.${layoutId}${page ? `.p${page.number}-${page.total}` : ""}`
      : `${version}.${serial}`;
  return {
    ok: true,
    serial,
    ...(keyId ? { keyId } : {}),
    layoutId,
    signature,
    message,
    page,
  };
}

export type VerifyResult =
  | { valid: true; serial: string; keyId?: string; layoutId?: string; page?: { number: number; total: number } }
  | { valid: false; reason: "malformed" | "wrong_version" | "bad_signature" | "bad_public_key" | "unknown_key_id" };

export async function verifyPayload(payload: string, publicKeySet: PublicKeySet): Promise<VerifyResult> {
  const p = parsePayload(payload);
  if (!p.ok) return { valid: false, reason: p.reason };
  const keys = typeof publicKeySet === "string"
    ? { legacy: publicKeySet, k_legacy: publicKeySet }
    : publicKeySet;
  const candidates = p.keyId
    ? keys[p.keyId] ? [keys[p.keyId]] : []
    : [...new Set(Object.values(keys))];
  if (p.keyId && !candidates.length) return { valid: false, reason: "unknown_key_id" };
  if (!candidates.length) return { valid: false, reason: "bad_public_key" };

  let usableKey = false;
  for (const candidate of candidates) {
    let pub: Uint8Array;
    try {
      pub = b64uDecode(candidate);
      if (pub.length !== 32) continue;
      usableKey = true;
    } catch {
      continue;
    }
    try {
      if (await ed.verifyAsync(p.signature, new TextEncoder().encode(p.message), pub)) {
        return {
          valid: true,
          serial: p.serial,
          ...(p.keyId ? { keyId: p.keyId } : {}),
          layoutId: p.layoutId,
          ...(p.page ? { page: p.page } : {}),
        };
      }
    } catch {
      continue;
    }
  }
  return { valid: false, reason: usableKey ? "bad_signature" : "bad_public_key" };
}
