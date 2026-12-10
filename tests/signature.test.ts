import { afterEach, describe, it, expect, vi } from "vitest";
import { generateKeypair, privateKeyFromSeed, loadSigningKeyRing, makePayload, makeVersionedPayload } from "@/lib/crypto/server-keys";
import { verifyPayload, parsePayload } from "@/lib/crypto/sign";
import { b64uEncode } from "@/lib/crypto/encoding";

const kp = generateKeypair();
const priv = privateKeyFromSeed(kp.seedB64);
const good = makePayload(priv, "100001");

afterEach(() => vi.unstubAllEnvs());

describe("signature verification (offline, public key only)", () => {
  it("accepts a genuine payload", async () => {
    expect(await verifyPayload(good, kp.publicKeyB64u)).toEqual({ valid: true, serial: "100001" });
  });
  it("verifies the layout identifier embedded in a new payload", async () => {
    const payload = makePayload(priv, "100002", "layout_abc-123");
    expect(await verifyPayload(payload, kp.publicKeyB64u)).toEqual({ valid: true, serial: "100002", layoutId: "layout_abc-123" });
  });
  it("verifies keyed v2 payloads offline using a rotating public-key set", async () => {
    const oldKey = privateKeyFromSeed(kp.seedB64);
    const rotated = generateKeypair();
    const rotatedPrivate = privateKeyFromSeed(rotated.seedB64);
    const oldPayload = makeVersionedPayload(oldKey, "k_previous", "001-00001-0001-6", "layout_abc-123");
    const newPayload = makeVersionedPayload(rotatedPrivate, "k_current", "001-00001-0002-3", "layout_abc-123", { number: 2, total: 3 });
    const publicKeys = { k_previous: kp.publicKeyB64u, k_current: rotated.publicKeyB64u };

    expect(await verifyPayload(good, publicKeys)).toMatchObject({ valid: true, serial: "100001" });
    expect(await verifyPayload(oldPayload, publicKeys)).toEqual({
      valid: true, serial: "001-00001-0001-6", keyId: "k_previous", layoutId: "layout_abc-123",
    });
    expect(await verifyPayload(newPayload, publicKeys)).toEqual({
      valid: true, serial: "001-00001-0002-3", keyId: "k_current", layoutId: "layout_abc-123", page: { number: 2, total: 3 },
    });
    expect(await verifyPayload(newPayload, { k_previous: kp.publicKeyB64u })).toEqual({ valid: false, reason: "unknown_key_id" });
    expect((await verifyPayload(newPayload.replace("k_current", "k_previous"), publicKeys)).valid).toBe(false);
  });
  it("loads the configured active signer only when its public key is bundled", async () => {
    const previous = generateKeypair();
    const active = generateKeypair();
    const keyRing = [
      { id: "k_previous", seedB64: previous.seedB64 },
      { id: "k_active", seedB64: active.seedB64 },
    ];
    vi.stubEnv("AMANA_SIGNING_KEYS", JSON.stringify(keyRing));
    vi.stubEnv("AMANA_ACTIVE_KEY_ID", "k_active");
    vi.stubEnv("NEXT_PUBLIC_AMANA_PUBLIC_KEYS", JSON.stringify({
      k_previous: previous.publicKeyB64u,
      k_active: active.publicKeyB64u,
    }));
    vi.stubEnv("NEXT_PUBLIC_AMANA_PUBLIC_KEY", "");

    const signer = loadSigningKeyRing();
    const payload = makeVersionedPayload(signer.activePrivateKey, signer.activeKeyId, "001-00001-0001-6");
    expect(signer.activeKeyId).toBe("k_active");
    expect(await verifyPayload(payload, signer.publicKeys)).toMatchObject({
      valid: true, keyId: "k_active", serial: "001-00001-0001-6",
    });

    vi.stubEnv("NEXT_PUBLIC_AMANA_PUBLIC_KEYS", JSON.stringify({ k_previous: previous.publicKeyB64u }));
    expect(() => loadSigningKeyRing()).toThrow("NEXT_PUBLIC_AMANA_PUBLIC_KEYS is missing or mismatches k_active");
  });
  it("binds essay page numbers into each page QR signature", async () => {
    const payload = makePayload(priv, "100003", "layout_abc-123", { number: 2, total: 3 });
    expect(await verifyPayload(payload, kp.publicKeyB64u)).toEqual({
      valid: true, serial: "100003", layoutId: "layout_abc-123", page: { number: 2, total: 3 },
    });
    expect((await verifyPayload(payload.replace(".p2-3.", ".p1-3."), kp.publicKeyB64u)).valid).toBe(false);
  });
  it("rejects a forged QR: valid format, signature from another key", async () => {
    const other = privateKeyFromSeed(generateKeypair().seedB64);
    const forged = makePayload(other, "100001");
    expect(parsePayload(forged).ok).toBe(true);
    expect(await verifyPayload(forged, kp.publicKeyB64u)).toEqual({ valid: false, reason: "bad_signature" });
  });
  it("rejects a valid signature moved to another serial", async () => {
    const sig = good.split(".")[2];
    expect((await verifyPayload(`v1.100002.${sig}`, kp.publicKeyB64u)).valid).toBe(false);
  });
  it("rejects unsupported payload versions", async () => {
    const sig = good.split(".")[2];
    expect(await verifyPayload(`v3.100001.${sig}`, kp.publicKeyB64u)).toEqual({ valid: false, reason: "wrong_version" });
  });
  it("rejects malformed payloads", async () => {
    for (const bad of ["", "garbage", "v1.100001", "v1..AAAA", "v1.100001.%%%", `v1.100001.${b64uEncode(new Uint8Array(10))}`, "v1.a.b.c", "x".repeat(400)]) {
      const r = await verifyPayload(bad, kp.publicKeyB64u);
      expect(r.valid).toBe(false);
    }
  });
  it("rejects a bad public key instead of throwing", async () => {
    expect(await verifyPayload(good, "AAAA")).toEqual({ valid: false, reason: "bad_public_key" });
  });
});
