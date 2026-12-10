/**
 * Sheet PDF generator. Port of generate_sheets.py: same geometry (src/config/sheet.ts),
 * same QR payload. Drawn with pdf-lib; Arabic is shaped by fontkit (Cairo), which emits a
 * fully reversed run, so mixed Arabic/Latin text is split into runs and laid out right-to-left.
 */
import { PDFDocument, PDFFont, PDFPage, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import QRCode from "qrcode";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SHEET, LEGACY_LAYOUT, layoutManifest, type SheetLayout } from "@/config/sheet";

const MM = 72 / 25.4;
const mm = (v: number) => v * MM;
const BLACK = rgb(0, 0, 0);
const ARABIC = /[\u0600-\u06FF]/;

type Fonts = { regular: PDFFont; bold: PDFFont };

/** Split into runs of Arabic vs other text and return them in visual (left-to-right) order for an RTL string. */
function visualRuns(text: string): { t: string; ar: boolean }[] {
  const runs: { t: string; ar: boolean }[] = [];
  for (const ch of text) {
    const ar = ARABIC.test(ch);
    const neutral = /[\s:\-().]/.test(ch);
    const last = runs[runs.length - 1];
    if (last && (last.ar === ar || neutral)) last.t += ch;
    else if (neutral && !last) runs.push({ t: ch, ar: false });
    else runs.push({ t: ch, ar });
  }
  return runs.reverse();
}

function textWidth(font: PDFFont, size: number, text: string): number {
  return visualRuns(text).reduce((w, r) => w + font.widthOfTextAtSize(r.t, size), 0);
}

function draw(page: PDFPage, font: PDFFont, text: string, xMm: number, yMm: number, size: number, align: "left" | "center" | "right" = "left") {
  const w = textWidth(font, size, text);
  let x = mm(xMm) - (align === "center" ? w / 2 : align === "right" ? w : 0);
  const y = (SHEET.page.h - yMm) * MM;
  for (const r of visualRuns(text)) {
    page.drawText(r.t, { x, y, size, font, color: BLACK });
    x += font.widthOfTextAtSize(r.t, size);
  }
}

function drawQr(page: PDFPage, data: string, x: number, y: number, size: number) {
  const qr = QRCode.create(data, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const border = 2;
  const cell = size / (n + border * 2);
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!qr.modules.get(r, c)) { c++; continue; }
      let e = c;
      while (e < n && qr.modules.get(r, e)) e++;
      page.drawRectangle({
        x: mm(x + (c + border) * cell),
        y: (SHEET.page.h - (y + (r + border + 1) * cell)) * MM,
        width: mm((e - c) * cell + 0.02),
        height: mm(cell + 0.02),
        color: BLACK,
      });
      c = e;
    }
  }
}

function bubble(page: PDFPage, font: PDFFont, cx: number, cy: number, r: number, label?: string, size = 6) {
  page.drawCircle({ x: mm(cx), y: (SHEET.page.h - cy) * MM, size: mm(r), borderColor: BLACK, borderWidth: SHEET.bubbleStrokePt });
  if (label) draw(page, font, label, cx, cy + (size * 0.35) / MM, size, "center");
}

function drawSheet(page: PDFPage, f: Fonts, serial: string, payload: string, layout: SheetLayout, fallbackSubject: string) {
  const S = SHEET;
  const manifest = layoutManifest(layout);
  // Corner alignment marks.
  for (const mark of manifest.marks) {
    page.drawRectangle({ x: mm(mark.x), y: (S.page.h - mark.y - mark.size) * MM, width: mm(mark.size), height: mm(mark.size), color: BLACK });
  }
  draw(page, f.bold, "ورقة الإجابة - Answer Sheet", S.page.w / 2, 20, 16, "center");
  draw(page, f.regular, layout.subject || fallbackSubject, S.page.w / 2, 27, 10, "center");
  draw(page, f.regular, `${layout.examRound} · ${layout.examYear}`, S.page.w / 2, 32, 7, "center");

  // QR + serial (top right).
  drawQr(page, payload, manifest.qr.x, manifest.qr.y, manifest.qr.size);
  const qcx = manifest.qr.x + manifest.qr.size / 2;
  draw(page, f.bold, serial, qcx, manifest.qr.y + manifest.qr.size + 5, 11, "center");
  draw(page, f.regular, "الرقم التسلسلي - لا تكتب على الكود", qcx, manifest.qr.y + manifest.qr.size + 9, 7, "center");

  // Student info lines (centre).
  const fx = 62;
  const fw = manifest.qr.x - 8 - fx;
  ["اسم الطالب", "كود الطالب", "رقم اللجنة", "توقيع المراقب"].forEach((label, i) => {
    const y = 38 + i * 14;
    page.drawLine({ start: { x: mm(fx), y: (S.page.h - y - 3) * MM }, end: { x: mm(fx + fw), y: (S.page.h - y - 3) * MM }, thickness: 0.6, color: BLACK });
    draw(page, f.regular, label + ":", fx + fw, y, 9, "right");
  });

  // Student code grid: 8 columns x digits 0-9.
  draw(page, f.bold, "كود الطالب - ظلّل", S.code.originX + 18, S.code.originY - 5, 8, "center");
  for (let col = 0; col < S.codeDigits; col++) {
    const cx = S.code.originX + col * S.code.pitch;
    page.drawRectangle({ x: mm(cx - 2.4), y: (S.page.h - S.code.originY - 2.4) * MM, width: mm(4.8), height: mm(4.8), borderColor: BLACK, borderWidth: 0.5 });
  }
  for (const b of manifest.code) {
    bubble(page, f.regular, b.x, b.y, b.radius, b.label, 5);
  }

  for (const q of manifest.questions) {
    draw(page, f.bold, String(q.question + 1), q.x, q.y + 1.2, 8, "right");
  }
  for (let col = 0; col < manifest.answerColumns; col++) {
    const first = manifest.answers.find((b) => b.question === col * manifest.rowsPerColumn);
    if (!first) continue;
    for (const choice of manifest.choices) {
      const bubbleSpec = manifest.answers.find((b) => b.question === col * manifest.rowsPerColumn && b.label === choice);
      if (bubbleSpec) draw(page, f.bold, choice, bubbleSpec.x, bubbleSpec.y - 5, 7, "center");
    }
  }
  for (const b of manifest.answers) {
    bubble(page, f.regular, b.x, b.y, b.radius);
  }
  if (manifest.answerColumns > 1) {
    for (let col = 1; col < manifest.answerColumns; col++) {
      const left = manifest.questions.filter((q) => Math.floor(q.question / manifest.rowsPerColumn) === col - 1);
      const right = manifest.questions.filter((q) => Math.floor(q.question / manifest.rowsPerColumn) === col);
      if (!left.length || !right.length) continue;
      const sepX = (left[0].x + right[0].x) / 2;
      page.drawLine({
        start: { x: mm(sepX), y: (S.page.h - left[0].y + 8) * MM },
        end: { x: mm(sepX), y: (S.page.h - left[left.length - 1].y - 4) * MM },
        thickness: 0.3, color: BLACK, dashArray: [1, 2],
      });
    }
  }
  draw(page, f.regular, "ظلّل الدائرة كاملة بقلم أسود أو أزرق غامق - لا تثنِ الورقة - لا تكتب خارج الخانات", S.page.w / 2, S.page.h - 12, 7, "center");
  if (layout.demoWatermark) draw(page, f.bold, "نموذج تجريبي", S.page.w / 2, S.page.h - 5, 9, "center");
}

function drawEssayPage(page: PDFPage, f: Fonts, serial: string, payload: string, layout: SheetLayout, question: number) {
  const manifest = layoutManifest(layout);
  draw(page, f.bold, `إجابة السؤال المقالي ${question}`, SHEET.page.w / 2, 22, 16, "center");
  draw(page, f.bold, layout.subject, 18, 35, 10, "left");
  drawQr(page, payload, manifest.qr.x, manifest.qr.y, manifest.qr.size);
  draw(page, f.regular, `رقم الورقة: ${serial} · ${question}/${layout.essayCount}`, 18, 46, 9, "left");
  draw(page, f.regular, `${layout.examRound} · ${layout.examYear}`, 18, 56, 8, "left");
  draw(page, f.regular, "اسم الطالب:", 18, 66, 9, "left");
  page.drawLine({ start: { x: mm(18), y: mm(SHEET.page.h - 69) }, end: { x: mm(150), y: mm(SHEET.page.h - 69) }, thickness: 0.6, color: BLACK });
  const top = 78;
  const bottom = SHEET.page.h - 18;
  const gap = (bottom - top) / layout.essayLines;
  for (let line = 0; line < layout.essayLines; line++) {
    const y = top + gap * (line + 1);
    page.drawLine({ start: { x: mm(18), y: mm(SHEET.page.h - y) }, end: { x: mm(SHEET.page.w - 18), y: mm(SHEET.page.h - y) }, thickness: 0.5, color: BLACK });
  }
  if (layout.demoWatermark) draw(page, f.bold, "نموذج تجريبي", SHEET.page.w / 2, SHEET.page.h - 5, 9, "center");
}

export async function buildSheetsPdf(items: { serial: string; payload: string; essayPayloads?: string[]; layout?: SheetLayout }[], exam: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle("Amana Bubble Sheets");
  const dir = path.join(process.cwd(), "assets", "fonts");
  const fonts: Fonts = {
    regular: await doc.embedFont(readFileSync(path.join(dir, "Cairo_400Regular.ttf")), { subset: true }),
    bold: await doc.embedFont(readFileSync(path.join(dir, "Cairo_700Bold.ttf")), { subset: true }),
  };
  for (const it of items) {
    const layout = it.layout ?? { ...LEGACY_LAYOUT, subject: exam };
    const page = doc.addPage([mm(SHEET.page.w), mm(SHEET.page.h)]);
    drawSheet(page, fonts, it.serial, it.payload, layout, exam);
    for (let question = 1; question <= layout.essayCount; question++) {
      drawEssayPage(doc.addPage([mm(SHEET.page.w), mm(SHEET.page.h)]), fonts, it.serial, it.essayPayloads?.[question - 1] ?? it.payload, layout, question);
    }
  }
  return doc.save();
}
