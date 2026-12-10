/**
 * OpenCV.js pipeline: photo -> find the 4 corner marks -> perspective-warp to the canonical
 * sheet -> hand the warped gray image to the pure bubble reader (reader.ts).
 * `cv` is injected so the same code runs in the browser (script-loaded opencv.js) and in Node tests.
 */
import jsQR from "jsqr";
import { SHEET, markCenters, type Pt, type SheetLayout } from "@/config/sheet";
import { readSheet } from "./reader";
import type { BubbleRead, Fingerprint, Gray } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type CV = any;
export type RGBAImage = { data: Uint8ClampedArray | Uint8Array; width: number; height: number };

export type SheetScan =
  | { ok: false; reason: "no_marks" | "bad_geometry" }
  | { ok: true; fingerprint: Fingerprint; bubbles: BubbleRead[]; warped: Gray; corners: Pt[]; qrPayload: string | null };

const WARP_PX_PER_MM = 8;
const MAX_SIDE = 2200;

export function findMarks(cv: CV, gray: any): Pt[] | null {
  const W = gray.cols, H = gray.rows;
  const blur = new cv.Mat(), bin = new cv.Mat(), kernel = cv.Mat.ones(3, 3, cv.CV_8U);
  const contours = new cv.MatVector(), hier = new cv.Mat();
  try {
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    const block = (Math.round(Math.min(W, H) / 12) | 1) + 0;
    cv.adaptiveThreshold(blur, bin, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, block % 2 ? block : block + 1, 12);
    cv.morphologyEx(bin, bin, cv.MORPH_OPEN, kernel);
    cv.findContours(bin, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const minSide = Math.min(W, H) * 0.012;
    const cands: { c: Pt; area: number }[] = [];
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      const r = cv.boundingRect(cnt);
      if (process.env.AMANA_DEBUG && area > 100) console.log('cnt', Math.round(area), r.width, r.height, minSide);
      if (area > minSide * minSide && area < (Math.max(W, H) * 0.15) ** 2 && r.width > 0 && r.height > 0) {
        const ar = r.width / r.height;
        const extent = area / (r.width * r.height);
        // A square under perspective/rotation: allow aspect slack, extent >= 0.5 (rotated square is 0.5 of its bbox).
        const peri = cv.arcLength(cnt, true);
        const approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, 0.06 * peri, true);
        const quad = approx.rows === 4 && cv.isContourConvex(approx);
        approx.delete();
        const hull = new cv.Mat();
        cv.convexHull(cnt, hull);
        const solidity = area / Math.max(1, cv.contourArea(hull));
        hull.delete();
        if (quad && ar > 0.5 && ar < 2 && extent > 0.45 && solidity > 0.9) {
          const m = cv.moments(cnt);
          cands.push({ c: { x: m.m10 / m.m00, y: m.m01 / m.m00 }, area });
        }
      }
      cnt.delete();
    }
    if (process.env.AMANA_DEBUG) console.log('cands', cands.length, cands.map(c=>[Math.round(c.c.x),Math.round(c.c.y),Math.round(c.area)]));
    cands.sort((a, b) => b.area - a.area);
    const top = cands.filter((k) => k.area > cands[0]?.area * 0.4).slice(0, 4);
    if (top.length < 4) return null;
    const pts = top.map((t) => t.c);
    // Order TL, TR, BR, BL by sum/diff of coordinates.
    const sum = (p: Pt) => p.x + p.y, dif = (p: Pt) => p.x - p.y;
    const tl = pts.reduce((a, b) => (sum(b) < sum(a) ? b : a));
    const br = pts.reduce((a, b) => (sum(b) > sum(a) ? b : a));
    const tr = pts.reduce((a, b) => (dif(b) > dif(a) ? b : a));
    const bl = pts.reduce((a, b) => (dif(b) < dif(a) ? b : a));
    if (new Set([tl, tr, br, bl]).size < 4) return null;
    return [tl, tr, br, bl];
  } finally {
    blur.delete(); bin.delete(); kernel.delete(); contours.delete(); hier.delete();
  }
}

/** Warp to the canonical sheet. Returns the warped gray bytes at WARP_PX_PER_MM. */
export function warpToCanonical(cv: CV, gray: any, corners: Pt[]): Gray {
  const s = WARP_PX_PER_MM;
  const W = Math.round(SHEET.page.w * s), H = Math.round(SHEET.page.h * s);
  const dstPts = markCenters().flatMap((p) => [p.x * s, p.y * s]);
  const srcM = cv.matFromArray(4, 1, cv.CV_32FC2, corners.flatMap((p) => [p.x, p.y]));
  const dstM = cv.matFromArray(4, 1, cv.CV_32FC2, dstPts);
  const M = cv.getPerspectiveTransform(srcM, dstM);
  const out = new cv.Mat();
  cv.warpPerspective(gray, out, M, new cv.Size(W, H), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
  const data = new Uint8Array(out.data);
  srcM.delete(); dstM.delete(); M.delete(); out.delete();
  return { data, width: W, height: H, pxPerMm: s };
}

/** Decode the QR printed on the sheet from the warped image (crop around the configured QR box). */
export function decodeQr(warped: Gray): string | null {
  const s = warped.pxPerMm, pad = 2;
  const x0 = Math.round((SHEET.qr.x - pad) * s), y0 = Math.round((SHEET.qr.y - pad) * s);
  const w = Math.round((SHEET.qr.size + pad * 2) * s), h = w;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = warped.data[(y0 + y) * warped.width + x0 + x];
    const i = (y * w + x) * 4;
    rgba[i] = rgba[i + 1] = rgba[i + 2] = v; rgba[i + 3] = 255;
  }
  return jsQR(rgba, w, h, { inversionAttempts: "dontInvert" })?.data ?? null;
}

export function scanSheet(cv: CV, img: RGBAImage, layout?: SheetLayout): SheetScan {
  const full = new cv.Mat(img.height, img.width, cv.CV_8UC4);
  full.data.set(img.data);
  const grayFull = new cv.Mat();
  cv.cvtColor(full, grayFull, cv.COLOR_RGBA2GRAY);
  full.delete();
  let scale = 1;
  let gray = grayFull;
  const maxSide = Math.max(img.width, img.height);
  if (maxSide > MAX_SIDE) {
    scale = MAX_SIDE / maxSide;
    gray = new cv.Mat();
    cv.resize(grayFull, gray, new cv.Size(Math.round(img.width * scale), Math.round(img.height * scale)), 0, 0, cv.INTER_AREA);
  }
  try {
    const marks = findMarks(cv, gray);
    if (!marks) return { ok: false, reason: "no_marks" };
    // Geometry sanity: the quad must have roughly the sheet's aspect ratio (297/210) and be convex.
    const d = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
    const w = (d(marks[0], marks[1]) + d(marks[3], marks[2])) / 2, h = (d(marks[0], marks[3]) + d(marks[1], marks[2])) / 2;
    const want = (SHEET.page.h - 2 * (SHEET.marks.margin + SHEET.marks.size / 2)) / (SHEET.page.w - 2 * (SHEET.marks.margin + SHEET.marks.size / 2));
    const ratio = h / w;
    if (ratio < want * 0.7 || ratio > want * 1.4) return { ok: false, reason: "bad_geometry" };
    const warped = warpToCanonical(cv, gray, marks);
    const { fingerprint, bubbles } = readSheet(warped, layout);
    return { ok: true, fingerprint, bubbles, warped, corners: marks.map((p) => ({ x: p.x / scale, y: p.y / scale })), qrPayload: decodeQr(warped) };
  } finally {
    if (gray !== grayFull) gray.delete();
    grayFull.delete();
  }
}

/** Downscale the warped sheet to 4 px/mm for storage (smaller evidence image). */
export function halve(g: Gray): Gray {
  const w = g.width >> 1, h = g.height >> 1;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 2 * y * g.width + 2 * x;
    out[y * w + x] = (g.data[i] + g.data[i + 1] + g.data[i + g.width] + g.data[i + g.width + 1]) >> 2;
  }
  return { data: out, width: w, height: h, pxPerMm: g.pxPerMm / 2 };
}
