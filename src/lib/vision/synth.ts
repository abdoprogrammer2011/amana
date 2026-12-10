/**
 * Synthetic sheet renderer used by tests and the bundled sample photos. It draws the sheet
 * from the same geometry config (corner marks, QR, outlines, digit glyphs inside the code
 * bubbles), fills chosen bubbles, then simulates a camera: perspective, lighting gradient,
 * blur and noise. It is NOT a substitute for real printed-and-photographed sheets.
 */
import QRCode from "qrcode";
import { SHEET, layoutManifest, markCenters, LEGACY_LAYOUT, type Pt, type SheetLayout } from "@/config/sheet";

export type RGBA = { data: Uint8ClampedArray; width: number; height: number };

// 3x5 digit glyphs ("1" = ink) so code bubbles carry printed digits like the real sheet.
const GLYPH: Record<string, string> = {
  "0": "111101101101111", "1": "010110010010111", "2": "111001111100111", "3": "111001111001111", "4": "101101111001001",
  "5": "111100111001111", "6": "111100111101111", "7": "111001001001001", "8": "111101111101111", "9": "111101111001111",
};

export type SheetFill = {
  answers: string;         // One canonical A-F value per question, '-' blank, or '*' for multiple marks
  code: string;            // 8 digits, '-' leaves the column blank
  ink?: number;            // gray value of filled bubbles: ~25 pen, ~95 pencil
  fillRadiusFactor?: number; // 1 = full bubble, 0.5 = half-filled / sloppy
  partial?: number[];      // question numbers (1-based) filled only lightly (ambiguous marks)
};

/** Render the canonical sheet at `ppm` pixels per mm. */
export function renderSheetRaster(payload: string, fill: SheetFill, ppm = 10, layout: SheetLayout = LEGACY_LAYOUT): { data: Uint8Array; width: number; height: number; ppm: number } {
  const W = Math.round(SHEET.page.w * ppm), H = Math.round(SHEET.page.h * ppm);
  const manifest = layoutManifest(layout);
  const d = new Uint8Array(W * H).fill(255);
  const rect = (x0: number, y0: number, x1: number, y1: number, v: number) => {
    for (let y = Math.max(0, Math.floor(y0 * ppm)); y < Math.min(H, Math.ceil(y1 * ppm)); y++)
      for (let x = Math.max(0, Math.floor(x0 * ppm)); x < Math.min(W, Math.ceil(x1 * ppm)); x++) d[y * W + x] = Math.min(d[y * W + x], v);
  };
  const disc = (c: Pt, r: number, v: number) => {
    for (let y = Math.floor((c.y - r) * ppm); y <= Math.ceil((c.y + r) * ppm); y++)
      for (let x = Math.floor((c.x - r) * ppm); x <= Math.ceil((c.x + r) * ppm); x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        if (((x + 0.5) / ppm - c.x) ** 2 + ((y + 0.5) / ppm - c.y) ** 2 <= r * r) d[y * W + x] = Math.min(d[y * W + x], v);
      }
  };
  const ring = (c: Pt, r: number, w: number, v: number) => {
    const ro = r + w / 2, ri = r - w / 2;
    for (let y = Math.floor((c.y - ro) * ppm); y <= Math.ceil((c.y + ro) * ppm); y++)
      for (let x = Math.floor((c.x - ro) * ppm); x <= Math.ceil((c.x + ro) * ppm); x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const dd = Math.hypot((x + 0.5) / ppm - c.x, (y + 0.5) / ppm - c.y);
        if (dd <= ro && dd >= ri) d[y * W + x] = Math.min(d[y * W + x], v);
      }
  };
  // corner marks
  const m = SHEET.marks;
  for (const [x, y] of [[m.margin, m.margin], [SHEET.page.w - m.margin - m.size, m.margin], [m.margin, SHEET.page.h - m.margin - m.size], [SHEET.page.w - m.margin - m.size, SHEET.page.h - m.margin - m.size]])
    rect(x, y, x + m.size, y + m.size, 0);
  // QR (2 module quiet border, as in the PDF)
  const qr = QRCode.create(payload, { errorCorrectionLevel: "M" });
  const n = qr.modules.size, cell = manifest.qr.size / (n + 4);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
    if (qr.modules.get(r, c)) rect(manifest.qr.x + (c + 2) * cell, manifest.qr.y + (r + 2) * cell, manifest.qr.x + (c + 3) * cell, manifest.qr.y + (r + 3) * cell, 0);
  const ink = fill.ink ?? 30, rf = fill.fillRadiusFactor ?? 0.95;
  const partial = new Set(fill.partial ?? []);
  // answer bubbles
  for (let q = 0; q < layout.questionCount; q++) {
    const ch = fill.answers[q] ?? "-";
    const picks = ch === "*" ? [0, 1] : ch >= "A" && ch <= "F" ? [ch.charCodeAt(0) - 65] : [];
    for (const spec of manifest.answers.filter((bubble) => bubble.question === q)) {
      const c = { x: spec.x, y: spec.y };
      ring(c, spec.radius, 0.28, 20);
      if (picks.includes(spec.choice)) disc(c, spec.radius * rf * (partial.has(q + 1) ? 0.4 : 1), ink);
    }
  }
  // code bubbles with printed digit glyphs
  for (let col = 0; col < SHEET.codeDigits; col++) for (let dg = 0; dg < 10; dg++) {
    const spec = manifest.code[col * 10 + dg];
    const c = { x: spec.x, y: spec.y };
    ring(c, spec.radius, 0.28, 20);
    const g = GLYPH[String(dg)], gw = 0.35;
    for (let i = 0; i < 15; i++) if (g[i] === "1") {
      const gx = c.x - 0.525 + (i % 3) * gw, gy = c.y - 0.875 + Math.floor(i / 3) * gw;
      rect(gx, gy, gx + gw, gy + gw, 70);
    }
    if (fill.code[col] === String(dg)) disc(c, spec.radius * rf, ink);
  }
  return { data: d, width: W, height: H, ppm };
}

/** Solve the 3x3 homography mapping 4 src points to 4 dst points (row-major, h33 = 1). */
export function homography(src: Pt[], dst: Pt[]): number[] {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) if (r !== c) {
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return [...Array.from({ length: 8 }, (_, i) => A[i][8] / A[i][i]), 1];
}
const apply = (H: number[], x: number, y: number): Pt => {
  const w = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w };
};
const invert3 = (m: number[]): number[] => {
  const [a, b, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det, (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det, (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det];
};

export type Camera = {
  width: number; height: number;
  /** Where the 4 page corners (TL, TR, BR, BL) land in the photo, in pixels. */
  quad: Pt[];
  gradient?: number;   // 0..0.5 lighting falloff across the photo
  blur?: number;       // box blur passes (0..2)
  noise?: number;      // gaussian sigma in gray levels
  seed?: number;
};

/** A hand-held-looking quad: rotation in degrees, keystone 0..0.15, and fill of the frame. */
export function cameraQuad(width: number, height: number, opt: { angle?: number; keystone?: number; coverage?: number; dx?: number; dy?: number } = {}): Pt[] {
  const { angle = 0, keystone = 0, coverage = 0.9, dx = 0, dy = 0 } = opt;
  const sc = Math.min(width / SHEET.page.w, height / SHEET.page.h) * coverage;
  const hw = (SHEET.page.w * sc) / 2, hh = (SHEET.page.h * sc) / 2;
  const pts = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  const t = (angle * Math.PI) / 180;
  return pts.map(([x, y], i) => {
    const xs = x * (i < 2 ? 1 - keystone : 1); // top edge farther from the camera: keystone
    return { x: width / 2 + xs * Math.cos(t) - y * Math.sin(t) + dx, y: height / 2 + xs * Math.sin(t) + y * Math.cos(t) + dy };
  });
}

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/** Simulate photographing the rendered sheet. Returns RGBA like canvas ImageData. */
export function photograph(sheet: ReturnType<typeof renderSheetRaster>, cam: Camera): RGBA {
  const { width: W, height: H } = cam;
  const pageCorners: Pt[] = [{ x: 0, y: 0 }, { x: SHEET.page.w, y: 0 }, { x: SHEET.page.w, y: SHEET.page.h }, { x: 0, y: SHEET.page.h }];
  const Hm = homography(pageCorners, cam.quad);
  const Hi = invert3(Hm);
  const rand = rng(cam.seed ?? 7);
  const out = new Uint8ClampedArray(W * H * 4);
  const gray = new Float32Array(W * H);
  const samp = (xmm: number, ymm: number) => {
    const fx = xmm * sheet.ppm - 0.5, fy = ymm * sheet.ppm - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const g = (x: number, y: number) => sheet.data[Math.min(sheet.height - 1, Math.max(0, y)) * sheet.width + Math.min(sheet.width - 1, Math.max(0, x))];
    return (g(x0, y0) * (1 - tx) + g(x0 + 1, y0) * tx) * (1 - ty) + (g(x0, y0 + 1) * (1 - tx) + g(x0 + 1, y0 + 1) * tx) * ty;
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    // 2x2 supersampling for anti-aliasing
    for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) {
      const p = apply(Hi, x + 0.25 + sx * 0.5, y + 0.25 + sy * 0.5);
      v += p.x < 0 || p.y < 0 || p.x > SHEET.page.w || p.y > SHEET.page.h ? 110 + ((x * 7 + y * 13) % 17) : samp(p.x, p.y) * 0.96;
    }
    gray[y * W + x] = v / 4;
  }
  for (let pass = 0; pass < (cam.blur ?? 1); pass++) {
    const tmp = new Float32Array(gray);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += tmp[(y + dy) * W + x + dx];
      gray[y * W + x] = s / 9;
    }
  }
  const grad = cam.gradient ?? 0, sigma = cam.noise ?? 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const light = 1 - grad * ((x / W) * 0.7 + (y / H) * 0.3);
    const nz = sigma ? (rand() + rand() + rand() + rand() - 2) * sigma * 1.7 : 0;
    const v = Math.max(0, Math.min(255, gray[y * W + x] * light + nz));
    const i = (y * W + x) * 4;
    out[i] = out[i + 1] = out[i + 2] = v; out[i + 3] = 255;
  }
  return { data: out, width: W, height: H };
}

export { markCenters };
