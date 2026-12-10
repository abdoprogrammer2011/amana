/**
 * Writes SIMULATED sample photos to public/samples (not real camera photos). Signed with the key in your env,
 * so run `npm run samples` after `npm run keygen` if you want the QR codes to verify in your instance.
 */
import { PNG } from "pngjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { loadPrivateKey, makePayload } from "../src/lib/crypto/server-keys";
import { renderSheetRaster, photograph, cameraQuad } from "../src/lib/vision/synth";

const priv = loadPrivateKey();
const A = (s: string) => s.padEnd(50, "A").slice(0, 50);
const sheets: Record<string, { serial: string; answers: string; code: string }> = {
  s1: { serial: "100001", answers: A("ABCDABCDABCD-ABCDABCDABCDABCDDCBAABCDABCDBBCDABCDABCD"), code: "20250001" },
  s2: { serial: "100002", answers: A("DCBADCBADCBAD*BADCBAABCDDCBADCBAABCDCCBADCBAABCDDCBA"), code: "20250002" },
  s3: { serial: "100003", answers: A("BBBBAAAACCCCDDDDABABABABCDCDCDCDABCDABCDABCDABCDAB"), code: "20250003" },
};
type Shot = { file: string; sheet: string; fill?: object; cam: object; paperOf?: string };
const W = 1000, H = 1400;
const shots: Shot[] = [
  { file: "sample-100001-a.png", sheet: "s1", cam: { angle: 2, keystone: 0.02 } },
  { file: "sample-100001-b.png", sheet: "s1", cam: { angle: -6, keystone: 0.05, coverage: 0.82 }, fill: { ink: 40 } },
  { file: "sample-100001-c.png", sheet: "s1", cam: { angle: 5, keystone: 0.03, coverage: 0.8 }, fill: { ink: 55 } },
  { file: "sample-100002-a.png", sheet: "s2", cam: { angle: 4, keystone: 0.03, coverage: 0.84 } },
  { file: "sample-100003-pencil-dim.png", sheet: "s3", cam: { angle: -3, keystone: 0.04 }, fill: { ink: 115 } },
  // The swap: the paper of student 100001 (answers and code) carrying the QR of sheet 100002.
  { file: "sample-SWAPPED-qr100002-paper100001.png", sheet: "s2", paperOf: "s1", cam: { angle: 1, keystone: 0.02 } },
];
mkdirSync("public/samples", { recursive: true });
shots.forEach((s, i) => {
  const qrSheet = sheets[s.sheet], paper = sheets[s.paperOf ?? s.sheet];
  const raster = renderSheetRaster(makePayload(priv, qrSheet.serial), { answers: paper.answers, code: paper.code, ...(s.fill ?? {}) }, 8);
  const img = photograph(raster, { width: W, height: H, quad: cameraQuad(W, H, { coverage: 0.86, ...s.cam }), gradient: s.file.includes("dim") ? 0.45 : 0.2, blur: 1, noise: 4, seed: 11 + i });
  const png = new PNG({ width: W, height: H, colorType: 0, inputColorType: 6, inputHasAlpha: true });
  png.data = Buffer.from(img.data);
  writeFileSync(`public/samples/${s.file}`, PNG.sync.write(png, { colorType: 0, inputColorType: 6, inputHasAlpha: true }));
  console.log("wrote", s.file);
});
writeFileSync("public/samples/README.txt", "Simulated sample photos rendered from the sheet geometry (scripts/make-samples.ts). Not real camera photos.\n");
