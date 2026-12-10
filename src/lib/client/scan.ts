"use client";
import { scanSheet, halve, type SheetScan } from "@/lib/vision/cv";
import { verifyPayload, type PublicKeySet } from "@/lib/crypto/sign";
import { fileToRgba, grayToJpeg, loadOpenCv } from "./cvloader";
import { readSheet } from "@/lib/vision/reader";
import type { SheetLayout } from "@/config/sheet";

export type PhotoResult =
  | { ok: false; reason: "no_marks" | "bad_geometry" | "no_qr" | "forged" | "layout_unavailable" | "error"; detail?: string }
  | { ok: true; scan: Extract<SheetScan, { ok: true }>; serial: string; payload: string; evidence: Blob };

/** Photo -> OpenCV warp -> fingerprint, plus offline verification of the QR printed on the same sheet. */
export async function processPhoto(file: Blob, publicKeys: PublicKeySet, knownLayouts: SheetLayout[] = []): Promise<PhotoResult> {
  try {
    const [cv, img] = await Promise.all([loadOpenCv(), fileToRgba(file)]);
    let scan = scanSheet(cv, img);
    if (!scan.ok) return { ok: false, reason: scan.reason };
    if (!scan.qrPayload) return { ok: false, reason: "no_qr" };
    const payload = scan.qrPayload;
    const v = await verifyPayload(payload, publicKeys);
    if (!v.valid) return { ok: false, reason: "forged", detail: v.reason };
    if (v.layoutId) {
      let layout = knownLayouts.find((item) => item.id === v.layoutId);
      if (!layout) {
        let response: Response;
        try {
          response = await fetch(`/api/sheets/layout?payload=${encodeURIComponent(payload)}`);
        } catch {
          return { ok: false, reason: "layout_unavailable" };
        }
        if (!response.ok) return { ok: false, reason: "layout_unavailable" };
        const data = await response.json() as { layout: SheetLayout };
        layout = data.layout;
      }
      if (layout.id !== v.layoutId) return { ok: false, reason: "forged", detail: "layout_mismatch" };
      const read = readSheet(scan.warped, layout);
      scan = { ...scan, fingerprint: read.fingerprint, bubbles: read.bubbles };
    }
    const evidence = await grayToJpeg(halve(scan.warped));
    return { ok: true, scan, serial: v.serial, payload, evidence };
  } catch (e) {
    return { ok: false, reason: "error", detail: String(e) };
  }
}

export const photoErrorText: Record<string, string> = {
  no_marks: "لم أجد علامات الأركان الأربع. صوّر الورقة كاملة على سطح مستوٍ وبإضاءة جيدة.",
  bad_geometry: "شكل الورقة غير سليم. صوّر من الأعلى بدون ميل شديد.",
  no_qr: "لم أستطع قراءة رمز QR من الصورة. قرّب الكاميرا أو حسّن الإضاءة.",
  forged: "رمز QR غير موقّع من النظام. الورقة مرفوضة.",
  layout_unavailable: "إعداد هذه الورقة غير محفوظ على الجهاز. اتصل بالإنترنت وأعد تحميل شاشة المراقب لمزامنة الإعدادات ثم أعد التصوير.",
  error: "حدث خطأ أثناء معالجة الصورة.",
};
