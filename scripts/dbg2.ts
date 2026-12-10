import { generateKeypair, privateKeyFromSeed, makePayload } from "../src/lib/crypto/server-keys";
import { renderSheetRaster, photograph, cameraQuad } from "../src/lib/vision/synth";
import { findMarks, scanSheet } from "../src/lib/vision/cv";
import { loadCv } from "../tests/helpers";
import { PNG } from "pngjs"; import { writeFileSync } from "node:fs";
(async()=>{
const cv = await loadCv();
const kp = generateKeypair(); const priv = privateKeyFromSeed(kp.seedB64);
const payload = makePayload(priv, "100007");
const A = "ABCD".repeat(12)+"AB";
const sheet = renderSheetRaster(payload, { answers: A, code: "20250417" }, 10);
const W=1200,H=1650;
const img = photograph(sheet,{width:W,height:H,quad:cameraQuad(W,H,{angle:0}),gradient:0.25,blur:1,noise:4});
const png = new PNG({width:W,height:H}); png.data = Buffer.from(img.data); writeFileSync("/downloads/dbg.png", PNG.sync.write(png));
const r = scanSheet(cv,img); console.log(JSON.stringify(r.ok? {qr:r.qrPayload, fp:r.fingerprint.answers, c:r.fingerprint.code, q:r.fingerprint.quality, reasons:r.fingerprint.reasons, reg:r.fingerprint.registration}: r));
if(r.ok){ console.log(r.corners); }
})();
