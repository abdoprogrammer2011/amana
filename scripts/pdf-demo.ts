import { writeFileSync } from "node:fs";
import { generateKeypair, privateKeyFromSeed, makePayload } from "../src/lib/crypto/server-keys";
import { buildSheetsPdf } from "../src/server/sheets-pdf";
(async () => {
  const kp = generateKeypair();
  const priv = privateKeyFromSeed(kp.seedB64);
  const items = [100001, 100002].map((n) => ({ serial: String(n), payload: makePayload(priv, String(n)) }));
  writeFileSync("/tmp/demo.pdf", await buildSheetsPdf(items, "امتحان تجريبي - للمحاكاة فقط"));
})();
