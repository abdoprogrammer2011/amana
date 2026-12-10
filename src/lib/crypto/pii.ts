/** AES-256-GCM encryption for student PII at rest. Key: env PII_KEY (base64, 32 bytes). Server only. */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function key(): Buffer {
  const k = process.env.PII_KEY;
  if (!k) throw new Error("PII_KEY is not set");
  const buf = Buffer.from(k, "base64");
  if (buf.length !== 32) throw new Error("PII_KEY must be 32 bytes, base64 encoded");
  return buf;
}

/** Output: base64( iv(12) | tag(16) | ciphertext ). */
export function encryptPii(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

export function decryptPii(enc: string): string {
  const raw = Buffer.from(enc, "base64");
  const d = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}
