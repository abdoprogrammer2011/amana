/**
 * Bubble reader. Pure TypeScript on a canonical (already perspective-warped) grayscale sheet,
 * so it is unit-testable in Node and identical in the browser.
 *
 * Per bubble: fill ratio = share of pixels inside the inner disc that are dark relative to the
 * LOCAL paper level (85th percentile of the surrounding window), so exposure and shadows cancel out.
 * Marked / unmarked cut-offs are adaptive per sheet (two-cluster split of all answer-bubble ratios).
 */
import { SHEET, LEGACY_LAYOUT, layoutManifest, type SheetLayout } from "@/config/sheet";
import { VISION } from "@/config/app";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "../crypto/encoding";
import type { BubbleRead, Fingerprint, Gray, ReadResult } from "./types";

type Probe = { ratio: number; ring: number };

function localPaper(g: Gray, cx: number, cy: number, halfPx: number): number {
  const hist = new Uint32Array(256);
  let n = 0;
  const x0 = Math.max(0, Math.floor(cx - halfPx)), x1 = Math.min(g.width - 1, Math.ceil(cx + halfPx));
  const y0 = Math.max(0, Math.floor(cy - halfPx)), y1 = Math.min(g.height - 1, Math.ceil(cy + halfPx));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { hist[g.data[y * g.width + x]]++; n++; }
  if (!n) return 255;
  let acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.85) return v; }
  return 255;
}

function probe(g: Gray, xMm: number, yMm: number, rMm: number, windowMm: number): Probe {
  const s = g.pxPerMm;
  const cx = xMm * s, cy = yMm * s, rIn = rMm * VISION.innerFraction * s;
  const paper = Math.max(60, localPaper(g, cx, cy, windowMm * s));
  const darkBelow = paper * 0.6;
  let dark = 0, total = 0;
  const x0 = Math.floor(cx - rIn), x1 = Math.ceil(cx + rIn), y0 = Math.floor(cy - rIn), y1 = Math.ceil(cy + rIn);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (x < 0 || y < 0 || x >= g.width || y >= g.height) continue;
    if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > rIn * rIn) continue;
    total++;
    if (g.data[y * g.width + x] < darkBelow) dark++;
  }
  // Registration: is the printed outline within +-0.35 mm of where the grid says?
  let ringHits = 0;
  const A = 24;
  for (let i = 0; i < A; i++) {
    const a = (i / A) * Math.PI * 2;
    let min = 255;
    for (let d = -0.35; d <= 0.35; d += 0.1) {
      const px = Math.round(cx + Math.cos(a) * (rMm + d) * s), py = Math.round(cy + Math.sin(a) * (rMm + d) * s);
      if (px >= 0 && py >= 0 && px < g.width && py < g.height) min = Math.min(min, g.data[py * g.width + px]);
    }
    if (min < paper * 0.8) ringHits++;
  }
  return { ratio: total ? dark / total : 0, ring: ringHits / A };
}

/** Otsu-style split of fill ratios into two clusters. Returns the cut-off and whether the split is trustworthy. */
export function adaptiveThreshold(ratios: number[]): { marked: number; adaptive: boolean } {
  const bins = 25;
  const hist = new Array(bins).fill(0);
  for (const r of ratios) hist[Math.min(bins - 1, Math.floor(r * bins))]++;
  const total = ratios.length;
  let sumAll = 0;
  for (let i = 0; i < bins; i++) sumAll += (i + 0.5) * hist[i];
  let wB = 0, sumB = 0, best = -1, bestT = -1;
  for (let t = 0; t < bins - 1; t++) {
    wB += hist[t]; sumB += (t + 0.5) * hist[t];
    const wF = total - wB;
    if (!wB || !wF) continue;
    const mB = sumB / wB, mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; bestT = t; }
  }
  if (bestT < 0) return { marked: VISION.fallbackMarked, adaptive: false };
  let lo = 0, nLo = 0, hi = 0, nHi = 0;
  ratios.forEach((r) => { if (Math.floor(Math.min(r, 0.9999) * bins) <= bestT) { lo += r; nLo++; } else { hi += r; nHi++; } });
  const mLo = lo / nLo, mHi = hi / nHi;
  if (!nHi || mHi - mLo < VISION.minClusterGap) return { marked: VISION.fallbackMarked, adaptive: false };
  return { marked: Math.min(0.7, Math.max(0.3, (mLo + mHi) / 2)), adaptive: true };
}

type Cell = { ch: string; conf: number };

/** Decide one row of bubbles. `symbols` maps index to output character. */
function decideRow(ratios: number[], hi: number, lo: number, symbols: string[]): Cell {
  const marked = ratios.map((r, i) => (r >= hi ? i : -1)).filter((i) => i >= 0);
  const amb = ratios.map((r, i) => (r < hi && r >= lo ? i : -1)).filter((i) => i >= 0);
  if (marked.length === 1) {
    const m = marked[0];
    const otherMax = Math.max(0, ...ratios.filter((_, i) => i !== m));
    // A faint smudge next to one clear mark (erasure) is not ambiguity; a comparable mark is.
    if (amb.length && ratios[m] < otherMax * 1.5) return { ch: "?", conf: 0 };
    return { ch: symbols[m], conf: Math.min(1, (ratios[m] - otherMax) / 0.5) };
  }
  if (marked.length >= 2) return { ch: "*", conf: Math.min(1, (Math.min(...marked.map((i) => ratios[i])) - lo) / 0.4) };
  if (amb.length) return { ch: "?", conf: 0 };
  return { ch: "-", conf: Math.max(0, 1 - Math.max(...ratios) / hi) };
}

export function readSheet(g: Gray, layout: SheetLayout = LEGACY_LAYOUT): ReadResult {
  const manifest = layoutManifest(layout);
  const nCh = manifest.choices.length;
  const bubbles: BubbleRead[] = [];
  const ansRatios: number[][] = Array.from({ length: layout.questionCount }, () => []);
  let ringSum = 0, ringN = 0;

  for (const spec of manifest.answers) {
    const r = probe(g, spec.x, spec.y, spec.radius, spec.window);
    ansRatios[spec.question][spec.choice] = r.ratio;
    ringSum += r.ring; ringN++;
    bubbles.push({ kind: "answer", q: spec.question, k: spec.choice, x: spec.x, y: spec.y, r: spec.radius, ratio: r.ratio, state: "unmarked" });
  }
  const codeRatios: number[][] = [];
  for (let col = 0; col < SHEET.codeDigits; col++) {
    const row: number[] = [];
    for (let d = 0; d < 10; d++) {
      const p = manifest.code.find((b) => b.question === col && b.choice === d)!;
      const r = probe(g, p.x, p.y, p.radius, p.window);
      row.push(r.ratio); ringSum += r.ring; ringN++;
      bubbles.push({ kind: "code", q: col, k: d, x: p.x, y: p.y, r: p.radius, ratio: r.ratio, state: "unmarked" });
    }
    codeRatios.push(row);
  }

  // Code bubbles carry a printed digit that darkens the inner disc. Every column prints the same
  // digit in the same row, so subtract that row's baseline (25th percentile across the 8 columns,
  // capped so an all-same code cannot erase itself).
  for (let d = 0; d < 10; d++) {
    const col = codeRatios.map((r) => r[d]).sort((a, b) => a - b);
    const base = Math.min(0.4, col[Math.floor(col.length / 4)] ?? 0);
    codeRatios.forEach((r, ci) => {
      r[d] = Math.max(0, Math.min(1, (r[d] - base) / (1 - base)));
      const b = bubbles.find((x) => x.kind === "code" && x.q === ci && x.k === d);
      if (b) b.ratio = r[d];
    });
  }

  const th = adaptiveThreshold(ansRatios.flat());
  const hi = th.marked, lo = hi * VISION.ambiguousRatio;
  for (const b of bubbles) b.state = b.ratio >= hi ? "marked" : b.ratio >= lo ? "ambiguous" : "unmarked";

  const values = manifest.choices.map((_, index) => "ABCDEF"[index]);
  const cells = ansRatios.map((r) => decideRow(r, hi, lo, values));
  const digits = Array.from({ length: 10 }, (_, i) => String(i));
  const codeCells = codeRatios.map((r) => decideRow(r, hi, lo, digits));

  const answers = cells.map((c) => c.ch).join("");
  const conf = cells.map((c) => Math.round(c.conf * 100) / 100);
  const ambiguous = cells.filter((c) => c.ch === "?").length;
  const registration = ringN ? ringSum / ringN : 0;
  const reasons: string[] = [];
  if (ambiguous > VISION.maxAmbiguousQuestions) reasons.push("too_many_ambiguous");
  if (registration < VISION.minRegistration) reasons.push("poor_registration");
  const confidence = Math.round((conf.reduce((a, b) => a + b, 0) / conf.length) * 100) / 100;

  const fingerprint: Fingerprint = {
    v: 1, answers, conf, code: codeCells.map((c) => c.ch).join(""), confidence, ambiguous,
    registration: Math.round(registration * 100) / 100,
    quality: reasons.length ? "low" : "ok", reasons,
    thresholds: { marked: Math.round(hi * 100) / 100, ambiguousBelow: Math.round(lo * 100) / 100, adaptive: th.adaptive },
  };
  return { fingerprint, bubbles };
}

/** SHA-256 over the canonical vector. Identical decoded vectors give identical hashes. */
export function fingerprintHash(fp: Pick<Fingerprint, "answers" | "code">): string {
  return toHex(sha256(new TextEncoder().encode(`v1|${fp.answers}|${fp.code}`)));
}
