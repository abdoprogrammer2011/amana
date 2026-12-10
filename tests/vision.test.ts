import { describe, it, expect, beforeAll } from "vitest";
import { generateKeypair, privateKeyFromSeed, makePayload } from "@/lib/crypto/server-keys";
import { renderSheetRaster, photograph, cameraQuad } from "@/lib/vision/synth";
import { readSheet, fingerprintHash } from "@/lib/vision/reader";
import { compareFingerprints, codeMatchesTyped } from "@/lib/vision/compare";
import { scanSheet } from "@/lib/vision/cv";
import { verifyPayload } from "@/lib/crypto/sign";
import { loadCv } from "./helpers";
import { buildLayoutManifest, LEGACY_LAYOUT } from "@/config/sheet";

const kp = generateKeypair();
const priv = privateKeyFromSeed(kp.seedB64);
const payload = makePayload(priv, "100007");
const ANSWERS = "ABCDABCD-ABCDABCDABCDABCDABCDDCBAABCDABCDBBCDABCDAB".slice(0, 50).padEnd(50, "A");
const CODE = "20250417";

describe("bubble decoding on a canonical sheet (pure reader)", () => {
  it("decodes answers and student code exactly for clean pen fills", () => {
    const sheet = renderSheetRaster(payload, { answers: ANSWERS, code: CODE }, 8);
    const { fingerprint } = readSheet({ ...sheet, pxPerMm: 8 });
    expect(fingerprint.answers).toBe(ANSWERS);
    expect(fingerprint.code).toBe(CODE);
    expect(fingerprint.quality).toBe("ok");
    expect(fingerprint.registration).toBeGreaterThan(0.8);
  });
  it("reads a shorter configured question count without probing unused rows", () => {
    const config = { ...LEGACY_LAYOUT, id: "layout-test", subject: "لغة عربية", questionCount: 18, essayCount: 2, essayLines: 6 };
    const layout = { ...config, manifest: buildLayoutManifest(config, config.id) };
    const answers = "ABCDABCDABCDABCDAB";
    const sheet = renderSheetRaster(payload, { answers, code: CODE }, 8, layout);
    const { fingerprint } = readSheet({ ...sheet, pxPerMm: 8 }, layout);
    expect(fingerprint.answers).toBe(answers);
    expect(fingerprint.conf).toHaveLength(layout.questionCount);
    expect(fingerprint.quality).toBe("ok");
  });
  it("uses manifest geometry for 100 questions, six choices, and four columns", () => {
    const config = {
      ...LEGACY_LAYOUT, id: "layout-100-six", subject: "العلوم", questionCount: 100,
      choiceStyle: "numeric" as const, choiceCount: 6, columns: 4 as const,
    };
    const layout = { ...config, manifest: buildLayoutManifest(config, config.id) };
    const answers = "FABCDE".repeat(16) + "ABCD";
    const sheet = renderSheetRaster(payload, { answers, code: CODE }, 8, layout);
    const { fingerprint } = readSheet({ ...sheet, pxPerMm: 8 }, layout);
    expect(fingerprint.answers).toBe(answers);
    expect(fingerprint.conf).toHaveLength(100);
    expect(layout.manifest.answers).toHaveLength(600);
    expect(fingerprint.quality).toBe("ok");
  });
  it("uses two canonical choices for true/false layouts", () => {
    const config = {
      ...LEGACY_LAYOUT, id: "layout-true-false", questionCount: 12, trueFalse: true, choiceCount: 2,
    };
    const layout = { ...config, manifest: buildLayoutManifest(config, config.id) };
    const answers = "ABBAABBAABBA";
    const sheet = renderSheetRaster(payload, { answers, code: CODE }, 8, layout);
    expect(readSheet({ ...sheet, pxPerMm: 8 }, layout).fingerprint.answers).toBe(answers);
  });
  it("reads blanks and multiple marks", () => {
    const a = "A*--" + "B".repeat(46);
    const sheet = renderSheetRaster(payload, { answers: a, code: "1234567-" }, 8);
    const { fingerprint } = readSheet({ ...sheet, pxPerMm: 8 });
    expect(fingerprint.answers.slice(0, 4)).toBe("A*--");
    expect(fingerprint.code).toBe("1234567-");
  });
  it("handles pencil-grey marks with the adaptive threshold", () => {
    const sheet = renderSheetRaster(payload, { answers: ANSWERS, code: CODE, ink: 110 }, 8);
    expect(readSheet({ ...sheet, pxPerMm: 8 }).fingerprint.answers).toBe(ANSWERS);
  });
  it("marks a faint partial fill as ambiguous", () => {
    const sheet = renderSheetRaster(payload, { answers: ANSWERS, code: CODE, partial: [5] }, 8);
    const fp = readSheet({ ...sheet, pxPerMm: 8 }).fingerprint;
    expect(fp.answers[4]).toBe("?");
    expect(fp.ambiguous).toBe(1);
  });
  it("an all-blank sheet decodes as blank (no false marks)", () => {
    const sheet = renderSheetRaster(payload, { answers: "-".repeat(50), code: "--------" }, 8);
    const fp = readSheet({ ...sheet, pxPerMm: 8 }).fingerprint;
    expect(fp.answers).toBe("-".repeat(50));
    expect(fp.code).toBe("--------");
  });
  it("flags low quality when a sheet is mostly smudged", () => {
    const partial = Array.from({ length: 20 }, (_, i) => i + 1);
    const sheet = renderSheetRaster(payload, { answers: ANSWERS, code: CODE, partial }, 8);
    expect(readSheet({ ...sheet, pxPerMm: 8 }).fingerprint.quality).toBe("low");
  });
  it("identical vectors hash identically, different ones differ", () => {
    expect(fingerprintHash({ answers: ANSWERS, code: CODE })).toBe(fingerprintHash({ answers: ANSWERS, code: CODE }));
    expect(fingerprintHash({ answers: ANSWERS, code: CODE })).not.toBe(fingerprintHash({ answers: "B" + ANSWERS.slice(1), code: CODE }));
  });
});

describe("fingerprint comparison", () => {
  const conf = Array(50).fill(1);
  const base = { answers: ANSWERS, conf, code: CODE };
  it("tolerates up to K confident differences", () => {
    const other = { ...base, answers: "D" + ANSWERS.slice(1) };
    expect(compareFingerprints(base, other, 2).mismatch).toBe(false);
  });
  it("flags more than K confident differences", () => {
    const other = { ...base, answers: "DDD" + ANSWERS.slice(3) };
    const c = compareFingerprints(base, other, 2);
    expect(c.mismatch).toBe(true);
    expect(c.confidentDiffs.length).toBe(3);
  });
  it("ignores differences where a side is ambiguous or low confidence", () => {
    const answers = "?" + "?" + "?" + ANSWERS.slice(3);
    const c = compareFingerprints(base, { ...base, answers }, 0);
    expect(c.mismatch).toBe(false);
    expect(c.uncertainDiffs).toBe(3);
  });
  it("a different student code is a mismatch even if answers agree", () => {
    expect(compareFingerprints(base, { ...base, code: "99999999" }, 2).mismatch).toBe(true);
  });
  it("typed code check skips unreadable digits", () => {
    expect(codeMatchesTyped("2025041?", "20250417")).toBe("match");
    expect(codeMatchesTyped("2025041?", "20250418")).toBe("match"); // unreadable digit cannot contradict
    expect(codeMatchesTyped("2025042?", "20250417")).toBe("differs");
    expect(codeMatchesTyped("????????", "20250417")).toBe("unreadable");
  });
});

describe("full pipeline on simulated photos (OpenCV.js)", () => {
  let cv: any;
  beforeAll(async () => { cv = await loadCv(); });
  const cases = [
    { name: "straight", cam: { angle: 0, keystone: 0 } },
    { name: "rotated 7 degrees + keystone", cam: { angle: 7, keystone: 0.06 } },
    { name: "rotated -12 degrees, shifted", cam: { angle: -12, keystone: 0.04, dx: 20, dy: -15, coverage: 0.74 } },
  ];
  for (const c of cases) {
    it(`finds marks, warps, decodes the QR and the bubbles: ${c.name}`, async () => {
      const sheet = renderSheetRaster(payload, { answers: ANSWERS, code: CODE }, 10);
      const W = 1200, H = 1650;
      const img = photograph(sheet, { width: W, height: H, quad: cameraQuad(W, H, { coverage: 0.85, ...c.cam }), gradient: 0.25, blur: 1, noise: 4 });
      const res = scanSheet(cv, img);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.qrPayload).toBe(payload);
      expect((await verifyPayload(res.qrPayload!, kp.publicKeyB64u)).valid).toBe(true);
      const diffs = compareFingerprints({ answers: ANSWERS, conf: Array(50).fill(1), code: CODE }, res.fingerprint, 0);
      expect(diffs.confidentDiffs).toEqual([]);
      expect(res.fingerprint.code).toBe(CODE);
      expect(res.fingerprint.quality).toBe("ok");
    });
  }
  it("scans a QR-linked shorter answer layout", async () => {
    const config = { ...LEGACY_LAYOUT, id: "layout-50-question", subject: "العلوم", questionCount: 20, choiceStyle: "latin" as const, essayCount: 1, essayLines: 5 };
    const layout = { ...config, manifest: buildLayoutManifest(config, config.id) };
    const answers = "DCBA".repeat(5);
    const signed = makePayload(priv, "100009", layout.id);
    const sheet = renderSheetRaster(signed, { answers, code: CODE }, 10, layout);
    const W = 1200, H = 1650;
    const photo = photograph(sheet, { width: W, height: H, quad: cameraQuad(W, H, { angle: 4, keystone: 0.03 }), noise: 3 });
    const result = scanSheet(cv, photo, layout);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.qrPayload).toBe(signed);
    expect(result.fingerprint.answers).toBe(answers);
    expect(result.fingerprint.quality).toBe("ok");
  });
  it("reports no_marks for a photo without a sheet", () => {
    const blank = { data: new Uint8ClampedArray(800 * 600 * 4).fill(180), width: 800, height: 600 };
    expect(scanSheet(cv, blank)).toMatchObject({ ok: false, reason: "no_marks" });
  });
  it("two photos of the same sheet give (almost) the same vector; a swapped sheet does not", () => {
    const W = 1200, H = 1650;
    const a = renderSheetRaster(payload, { answers: ANSWERS, code: CODE }, 10);
    const other = "DCBA".repeat(12) + "AB";
    const b = renderSheetRaster(makePayload(priv, "100008"), { answers: other, code: "20250418" }, 10);
    const p1 = scanSheet(cv, photograph(a, { width: W, height: H, quad: cameraQuad(W, H, { angle: 3 }), noise: 5, seed: 1 }));
    const p2 = scanSheet(cv, photograph(a, { width: W, height: H, quad: cameraQuad(W, H, { angle: -5, keystone: 0.05 }), noise: 5, seed: 2, gradient: 0.3 }));
    const p3 = scanSheet(cv, photograph(b, { width: W, height: H, quad: cameraQuad(W, H, { angle: 2 }), noise: 5, seed: 3 }));
    if (!p1.ok || !p2.ok || !p3.ok) throw new Error("scan failed");
    expect(compareFingerprints(p1.fingerprint, p2.fingerprint, 2).mismatch).toBe(false);
    expect(compareFingerprints(p1.fingerprint, p3.fingerprint, 2).mismatch).toBe(true);
  });
});
