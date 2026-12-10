export type Gray = { data: Uint8Array | Uint8ClampedArray; width: number; height: number; pxPerMm: number };

/** Characters in an answers vector: A-F choice, '-' blank, '*' multiple marks, '?' ambiguous. */
export type Fingerprint = {
  v: 1;
  answers: string;          // length is the configured multiple-choice question count
  conf: number[];           // per-question confidence 0..1
  code: string;             // length = SHEET.codeDigits: digit, '-' blank, '*' multiple, '?' ambiguous
  confidence: number;       // overall 0..1
  ambiguous: number;        // number of ambiguous questions
  registration: number;     // 0..1, how well the printed grid sits where the config says
  quality: "ok" | "low";
  reasons: string[];        // why quality is low (machine codes)
  thresholds: { marked: number; ambiguousBelow: number; adaptive: boolean };
};

export type BubbleRead = { kind: "answer" | "code"; q: number; k: number; x: number; y: number; r: number; ratio: number; state: "marked" | "unmarked" | "ambiguous" };

export type ReadResult = { fingerprint: Fingerprint; bubbles: BubbleRead[] };
