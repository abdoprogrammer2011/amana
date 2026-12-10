/**
 * SERVER ONLY. Holds the Ed25519 private key (env AMANA_PRIVATE_KEY, base64 32-byte seed).
 * Never import this file from client code.
 */
import { createPrivateKey, createPublicKey, sign, generateKeyPairSync, KeyObject } from "node:crypto";
import { b64uEncode } from "./encoding";
import { getBundledPublicKeys } from "./sign";

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export function privateKeyFromSeed(seedB64: string): KeyObject {
  const seed = Buffer.from(seedB64, "base64");
  if (seed.length !== 32) throw new Error("AMANA_PRIVATE_KEY must be a base64 encoded 32-byte seed");
  return createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
}

export function publicKeyB64u(priv: KeyObject): string {
  const jwk = createPublicKey(priv).export({ format: "jwk" }) as { x: string };
  return jwk.x; // JWK uses base64url already
}

export function generateKeypair(): { seedB64: string; publicKeyB64u: string } {
  const { privateKey } = generateKeyPairSync("ed25519");
  const der = privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
  const seed = der.subarray(der.length - 32);
  return { seedB64: seed.toString("base64"), publicKeyB64u: publicKeyB64u(privateKey) };
}

export function loadPrivateKey(): KeyObject {
  const seed = process.env.AMANA_PRIVATE_KEY;
  if (!seed) throw new Error("AMANA_PRIVATE_KEY is not set (run `npm run keygen`)");
  return privateKeyFromSeed(seed);
}

export type SigningKeyRing = {
  activeKeyId: string;
  activePrivateKey: KeyObject;
  publicKeys: Record<string, string>;
};

const KEY_ID_RE = /^k_[A-Za-z0-9_-]{1,30}$/;

export function loadSigningKeyRing(): SigningKeyRing {
  const configuredRing = process.env.AMANA_SIGNING_KEYS;
  if (!configuredRing) {
    const activePrivateKey = loadPrivateKey();
    const derivedPublicKey = publicKeyB64u(activePrivateKey);
    const publicKeys = getBundledPublicKeys();
    if (publicKeys.k_legacy && publicKeys.k_legacy !== derivedPublicKey) {
      throw new Error("NEXT_PUBLIC_AMANA_PUBLIC_KEY does not match AMANA_PRIVATE_KEY");
    }
    return {
      activeKeyId: "k_legacy",
      activePrivateKey,
      publicKeys: { ...publicKeys, k_legacy: derivedPublicKey, legacy: publicKeys.legacy ?? derivedPublicKey },
    };
  }

  let entries: unknown;
  try {
    entries = JSON.parse(configuredRing);
  } catch {
    throw new Error("AMANA_SIGNING_KEYS must be a JSON array");
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("AMANA_SIGNING_KEYS must contain at least one key");
  }
  const parsed = entries.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("AMANA_SIGNING_KEYS contains an invalid entry");
    const { id, seedB64 } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !KEY_ID_RE.test(id) || typeof seedB64 !== "string") {
      throw new Error("AMANA_SIGNING_KEYS entries require a valid id and seedB64");
    }
    return { id, privateKey: privateKeyFromSeed(seedB64) };
  });
  if (new Set(parsed.map((key) => key.id)).size !== parsed.length) {
    throw new Error("AMANA_SIGNING_KEYS contains duplicate key ids");
  }

  const activeKeyId = process.env.AMANA_ACTIVE_KEY_ID;
  const active = parsed.find((key) => key.id === activeKeyId);
  if (!active) throw new Error("AMANA_ACTIVE_KEY_ID must match one key in AMANA_SIGNING_KEYS");
  const publicKeys = getBundledPublicKeys();
  for (const key of parsed) {
    if (publicKeys[key.id] !== publicKeyB64u(key.privateKey)) {
      throw new Error(`NEXT_PUBLIC_AMANA_PUBLIC_KEYS is missing or mismatches ${key.id}`);
    }
  }
  return { activeKeyId: active.id, activePrivateKey: active.privateKey, publicKeys };
}

export function makeVersionedPayload(
  priv: KeyObject,
  keyId: string,
  serial: string,
  layoutId?: string,
  page?: { number: number; total: number },
): string {
  if (!KEY_ID_RE.test(keyId) || !/^[0-9A-Za-z_-]{1,32}$/.test(serial)) {
    throw new Error("Invalid key id or serial for signed payload");
  }
  if (layoutId && !/^[0-9A-Za-z_-]{1,64}$/.test(layoutId)) throw new Error("Invalid layout identifier");
  if (page && (!layoutId || page.number < 1 || page.number > page.total || page.total > 100)) {
    throw new Error("Invalid page metadata for signed sheet payload");
  }
  const message = [
    "v2",
    keyId,
    serial,
    ...(layoutId ? [layoutId] : []),
    ...(page ? [`p${page.number}-${page.total}`] : []),
  ].join(".");
  const sig = sign(null, Buffer.from(message), priv);
  return `${message}.${b64uEncode(new Uint8Array(sig))}`;
}

export function makePayload(priv: KeyObject, serial: string, layoutId?: string, page?: { number: number; total: number }): string {
  const version = layoutId ? "v2" : "v1";
  if (page && (!layoutId || page.number < 1 || page.number > page.total || page.total > 100)) {
    throw new Error("Invalid page metadata for signed sheet payload");
  }
  const pageSegment = page ? `.p${page.number}-${page.total}` : "";
  const message = layoutId ? `${version}.${serial}.${layoutId}${pageSegment}` : `${version}.${serial}`;
  const sig = sign(null, Buffer.from(message), priv);
  return layoutId
    ? `${version}.${serial}.${layoutId}${pageSegment}.${b64uEncode(new Uint8Array(sig))}`
    : `${version}.${serial}.${b64uEncode(new Uint8Array(sig))}`;
}
