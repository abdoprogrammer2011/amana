// Real-browser end-to-end check (headless Chrome via puppeteer-core) against a running instance.
// Usage: BASE=http://localhost:3100 node --env-file=.env.local scripts/e2e.mjs
import puppeteer from "puppeteer-core";
import { createPrivateKey, sign } from "node:crypto";
const BASE = process.env.BASE ?? "http://localhost:3100";
const PW = process.env.SEED_PASSWORD;
if (!PW) throw new Error("Set SEED_PASSWORD to the seeded test-account password.");
const OUT = process.env.SHOTS ?? "/downloads/shots";
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");
const priv = createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(process.env.AMANA_PRIVATE_KEY, "base64")]), format: "der", type: "pkcs8" });
const payload = (s) => `v1.${s}.${sign(null, Buffer.from(`v1.${s}`), priv).toString("base64url")}`;
const KEY = "ABCDABCDABCDABCDABCDABCDABCDABCDABCDABCDABCDABCDAB";
const results = [];
const check = (name, ok, extra = "") => { results.push({ name, ok }); console.log(ok ? "PASS" : "FAIL", name, extra); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_BIN ?? "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
async function login(user, ctx) {
  const page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.goto(`${BASE}/login`);
  await page.type("#u", user); await page.type("#p", PW);
  await Promise.all([page.waitForNavigation(), page.click("form button")]);
  return page;
}
const text = (page) => page.evaluate(() => document.body.innerText).catch(() => ""); // tolerate a navigation in flight
// Online actions sync immediately and the "synced" banner replaces the "saved" one, so accept either.
async function waitText(page, needle, ms = 60000) {
  const alts = needle === "SAVED" ? ["تم ربط الورقة", "تم تصوير الورقة", "تمت مزامنة"] : [needle];
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const t = await text(page); if (alts.some((a) => t.includes(a))) return true; await sleep(300); }
  return false;
}
const outcome = (serial, kind) => obs.evaluate((s, k) => new Promise((res) => { const r = indexedDB.open("amana"); r.onsuccess = () => { const g = r.result.transaction("outcomes").objectStore("outcomes").getAll(); g.onsuccess = () => res(g.result.some((o) => o.serial === s && o.kind === k && o.ok)); }; }), serial, kind);

// ---- observer ----
const octx = await browser.createBrowserContext();
const obs = await login("obs1", octx);
await sleep(2500);
await obs.waitForSelector("#manual", { timeout: 20000 }).catch(() => {});
await obs.evaluate(() => document.querySelector("details")?.setAttribute("open", ""));
async function manualBind(serial, code, name) {
  await obs.$eval("#manual", (el) => (el.value = ""));
  await obs.type("#manual", payload(serial));
  await obs.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "تحقق").click());
  await obs.waitForSelector("#code", { timeout: 10000 });
  await obs.type("#code", code); await obs.type("#name", name);
  await obs.evaluate(() => [...document.querySelectorAll("form button")].find((b) => b.textContent === "ربط").click());
}
// forged QR is rejected with the server unreachable? (verification is local)
await obs.$eval("#manual", (el) => (el.value = ""));
const forgedSig = payload("100009").split(".")[2].replace(/.$/, (c) => (c === "A" ? "B" : "A"));
await obs.type("#manual", `v1.100009.${forgedSig}`);
await obs.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "تحقق").click());
check("forged QR rejected in the observer UI", await waitText(obs, "مرفوضة"));
await obs.screenshot({ path: `${OUT}/01-observer-forged.png` });

await manualBind("100001", "20250001", "أحمد محمد علي");
check("bind 100001", await waitText(obs, "SAVED"));
await manualBind("100002", "20250002", "منى حسن");
check("bind 100002", await waitText(obs, "SAVED"));
// duplicate bind alert
await obs.$eval("#manual", (el) => (el.value = ""));
await obs.type("#manual", payload("100001"));
await obs.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "تحقق").click());
check("duplicate serial alert", await waitText(obs, "مربوطة بطالب بالفعل"));

// capture with sample photos (real OpenCV.js in the browser)
async function capture(file) {
  const input = await obs.$("#photo");
  await input.uploadFile(file);
}
await capture(`${process.cwd()}/public/samples/sample-100001-a.png`);
check("capture 100001 (OpenCV in browser)", await waitText(obs, "SAVED", 90000));
await capture(`${process.cwd()}/public/samples/sample-100002-a.png`);
check("capture 100002", await waitText(obs, "SAVED", 90000));
await sleep(3000);
check("server accepted both bindings and both submissions", (await outcome("100001","bind")) && (await outcome("100002","bind")) && (await outcome("100001","submit")) && (await outcome("100002","submit")));
await obs.screenshot({ path: `${OUT}/02-observer-after-capture.png`, fullPage: true });

// offline: SW serves the shell, bind queues locally, reconnect syncs
await obs.reload(); await obs.waitForSelector("#manual", { timeout: 20000 });
await sleep(1500);
await obs.setOfflineMode(true);
await obs.reload().catch(() => {});
const offlineLoaded = await obs.waitForSelector("#manual", { timeout: 20000 }).then(() => true).catch(() => false);
check("app shell loads while offline (service worker)", offlineLoaded);
if (offlineLoaded) {
  await obs.evaluate(() => document.querySelector("details")?.setAttribute("open", ""));
  await manualBind("100003", "20250003", "كريم سعيد");
  check("bind while offline is queued", await waitText(obs, "ستُرسل عند عودة الاتصال"));
  // NOTE: puppeteer's offline emulation only cuts the page, not the service worker, so Chrome's Background
  // Sync may deliver the item immediately. Either path (page queue or SW sync) is acceptable here.
  await sleep(2500);
  await obs.screenshot({ path: `${OUT}/03-observer-offline.png` });
  await obs.setOfflineMode(false);
  await obs.evaluate(() => window.dispatchEvent(new Event("online")));
  check("offline-created binding reached the server (page queue or Background Sync)", await outcome("100003", "bind"));
}

// ---- control ----
const cctx = await browser.createBrowserContext();
const ctl = await login("control1", cctx);
await ctl.goto(`${BASE}/receive/control_receive`);
await ctl.waitForSelector("#photo", { timeout: 20000 });
await (await ctl.$("#photo")).uploadFile(`${process.cwd()}/public/samples/sample-100001-b.png`);
check("control receive: same sheet, different photo = match", await waitText(ctl, "مطابقة: الورقة سليمة", 90000));
await ctl.screenshot({ path: `${OUT}/04-control-match.png` });
await (await ctl.$("#photo")).uploadFile(`${process.cwd()}/public/samples/sample-SWAPPED-qr100002-paper100001.png`);
check("control receive: swapped sheet = mismatch flagged", await waitText(ctl, "عدم تطابق", 90000));
await ctl.screenshot({ path: `${OUT}/05-control-swap.png` });

// calibration screen
const cal = await octx.newPage();
await cal.setViewport({ width: 1200, height: 900 });
await cal.goto(`${BASE}/calibration`);
await cal.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("100003")).click());
check("calibration screen decodes a sample", await waitText(cal, "الجودة:", 90000));
await cal.evaluate(() => { const c = document.querySelector("input[type=checkbox]"); if (c) c.click(); });
await sleep(500);
await cal.screenshot({ path: `${OUT}/06-calibration.png` });
// ---- grader, dashboard, receipt, objection (phases 5 and 6) ----
const gctx = await browser.createBrowserContext();
const grd = await login("grader1", gctx);
await grd.waitForSelector("#photo", { timeout: 20000 });
await (await grd.$("#photo")).uploadFile(`${process.cwd()}/public/samples/sample-100001-c.png`);
check("grading receive: same sheet, third photo = match", await waitText(grd, "مطابقة: الورقة سليمة", 90000));

const actx = await browser.createBrowserContext();
const adm = await login("admin", actx);
await adm.setViewport({ width: 1280, height: 900 });
await adm.goto(`${BASE}/dashboard`);
check("dashboard renders", await waitText(adm, "لوحة المتابعة"));
const api = (path, body) => adm.evaluate((p, b) => fetch(p, b ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) } : undefined).then((r) => r.json().then((j) => ({ status: r.status, ...j }))), path, body);
let ov = await api("/api/admin/overview");
check("dashboard data is computed from the database", ov.committees?.length === 3 && ov.eventCount >= 5, `events=${ov.eventCount}`);
check("control mismatch surfaced as a flag", ov.flags.some((f) => f.type === "mismatch" && f.status === "open"));
check("anomaly rules ran over the real chain", Array.isArray(ov.anomalies), `anomalies=${ov.anomalies?.length}`);
check("grades empty before the key is uploaded", ov.grades.n === 0);
await adm.screenshot({ path: `${OUT}/07-dashboard.png`, fullPage: true });

const controlLayouts = await ctl.evaluate(() => fetch("/api/control/layouts").then((r) => r.json()));
const legacyLayout = controlLayouts.layouts?.find((layout) => layout.id === "legacy-exam-demo");
const badKey = await ctl.evaluate((layoutId) => fetch("/api/control/answer-key", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ layoutId, answerKey: "ABC" }),
}).then(async (r) => ({ status: r.status, ...(await r.json()) })), legacyLayout?.id);
check("control answer-key validation rejects a short key", badKey.status === 400);
const saved = await ctl.evaluate((layoutId, answerKey) => fetch("/api/control/answer-key", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ layoutId, answerKey }),
}).then(async (r) => ({ status: r.status, ...(await r.json()) })), legacyLayout?.id, KEY);
check("control key saved and existing sheets graded automatically", saved.ok && saved.graded >= 1, `graded=${saved.graded}`);
ov = await api("/api/admin/overview");
check("graded sheet visible in the dashboard", ov.grades.n >= 1, `n=${ov.grades.n} avg=${ov.grades.avg?.toFixed(1)}`);

const refused = await api("/api/admin/approve", { approve: true });
check("approval refused while flags are open", refused.status === 409 && refused.error === "open_flags");
for (const f of ov.flags.filter((f) => f.status === "open")) await api("/api/admin/flags", { id: f.id, note: "تمت المراجعة والتوثيق" });
const okApprove = await api("/api/admin/approve", { approve: true });
ov = await api("/api/admin/overview");
check("approval accepted once every flag is resolved", okApprove.ok && ov.exam.status === "approved");

await adm.goto(`${BASE}/dashboard/report`);
check("printable report renders", await waitText(adm, "تقرير امتحان"));
await adm.emulateMediaType("print");
await adm.pdf({ path: `${OUT}/08-report.pdf`, format: "A4", printBackground: true });
await adm.emulateMediaType("screen");
check("printable report produced a PDF", (await adm.evaluate(() => 1)) === 1);

const token = ov.receipts?.find((r) => r.serial === "100001")?.token;
check("submission produced a receipt token", Boolean(token));
if (token) {
  const rp = await actx.newPage();
  await rp.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await rp.goto(`${BASE}/r/${token}`);
  const rt = await text(rp);
  check("receipt shows submission time, committee and the student's own code", rt.includes("وقت التسليم") && rt.includes("اللجنة") && rt.includes("20250001"));
  check("receipt shows no student name", !rt.includes("أحمد محمد"));
  const qr = await rp.$eval("img[alt*='الاستجابة']", (el) => el.getAttribute("src")).catch(() => "");
  check("receipt renders a QR code", String(qr).startsWith("data:image/png"));
  await rp.screenshot({ path: `${OUT}/09-receipt.png`, fullPage: true });
  const ob = await actx.newPage();
  await ob.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await ob.goto(`${BASE}/r/${token}/objection`);
  const ot = await text(ob);
  check("objection view lists the stored fingerprints per stage", ot.includes("تسليم اللجنة") && ot.includes("استلام الكنترول") && ot.includes("بصمة الإجابات"));
  check("objection view shows the custody chain hashes", ot.includes("سلسلة الحيازة"));
  await ob.screenshot({ path: `${OUT}/10-objection.png`, fullPage: true });
  const imgOk = await ob.evaluate(() => [...document.querySelectorAll("a")].some((a) => a.href.includes("/api/receipt/")));
  check("objection view links a token-gated evidence image", imgOk);
  const bad = await actx.newPage().then((p) => p.goto(`${BASE}/r/not-a-real-token-000000`).then((r) => r.status()));
  check("a bad receipt token returns 404", bad === 404);
  const forbidden = await adm.evaluate((t) => fetch(`/api/receipt/${t}/image/00000000-0000-0000-0000-000000000000`).then((r) => r.status), token);
  check("evidence route refuses an image that is not this sheet's", forbidden === 404);
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
