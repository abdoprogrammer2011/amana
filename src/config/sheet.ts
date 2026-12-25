/**
 * SINGLE SOURCE OF TRUTH for the printed sheet geometry.
 * Ported from the original generate_sheets.py (ReportLab, bottom-left origin).
 * Here every coordinate is in millimetres with the origin at the TOP-LEFT of the page,
 * x to the right, y downward. The sheet generator, the bubble reader and the synthetic
 * sample renderer all read from this file, so calibrating against a real printed sheet
 * means editing only the numbers below (or overriding them with the calibration screen).
 */
export const SHEET = {
  version: "v1",
  page: { w: 210, h: 297 },
  /** 4 black square alignment marks: size and distance from the page edge. */
  marks: { size: 8, margin: 7, lineWidthPt: 0 },
  questions: 100,
  /** Choice labels in print order (k = 0 is the right-most bubble, RTL). */
  choices: ["أ", "ب", "ج", "د"] as const,
  /** Internal letters used in vectors, in the same order as `choices`. */
  choiceLetters: ["A", "B", "C", "D"] as const,
  codeDigits: 8,
  answers: {
    radius: 2.4,
    rowPitch: 6.9,
    choicePitch: 10,
    rowsPerColumn: 25,
    /** First row centre (mm from top). python: top_q = H - 107mm */
    firstRowY: 107,
    /** Right edge x of each question column (question number anchor). */
    columnAnchorX: [188, 101],
    /** Offset from the anchor to the first choice bubble centre (python: x0 - 14mm). */
    firstChoiceDx: -14,
  },
  code: {
    radius: 1.9,
    pitch: 5.2,
    /** x of column 0 centre, y of the column box centre. */
    originX: 15,
    originY: 38,
    /** Distance from originY down to digit 0 bubble centre (python: gy - 9mm). */
    firstDigitDy: 9,
  },
  qr: { size: 44, x: 150, y: 32 },
  /** Bubble outline stroke in the printed PDF, points. */
  bubbleStrokePt: 0.7,
} as const;

export type ChoiceStyle = "latin" | "arabic" | "numeric";
export type SheetLayoutConfig = {
  subject: string;
  examRound: string;
  examYear: number;
  questionCount: number;
  choiceStyle: ChoiceStyle;
  choiceCount: number;
  trueFalse: boolean;
  columns: 2 | 3 | 4;
  essayCount: number;
  essayLines: number;
  demoWatermark: boolean;
};

export type ManifestBubble = {
  question: number;
  choice: number;
  x: number;
  y: number;
  radius: number;
  window: number;
  label: string;
  value: string;
};

export type LayoutManifest = {
  version: 1;
  id: string;
  page: { width: number; height: number };
  marks: { x: number; y: number; size: number }[];
  qr: { x: number; y: number; size: number };
  answerColumns: number;
  rowsPerColumn: number;
  rowPitch: number;
  choices: string[];
  answers: ManifestBubble[];
  questions: { question: number; x: number; y: number }[];
  code: ManifestBubble[];
};

export type SheetLayout = SheetLayoutConfig & { id: string; manifest?: LayoutManifest };

export function choiceLabels(style: ChoiceStyle, count: number, trueFalse = false): string[] {
  if (trueFalse) return ["ص", "خ"];
  const all = style === "latin" ? ["A", "B", "C", "D", "E", "F"]
    : style === "numeric" ? ["1", "2", "3", "4", "5", "6"]
      : ["أ", "ب", "ج", "د", "هـ", "و"];
  return all.slice(0, count);
}

export function buildLayoutManifest(config: SheetLayoutConfig, id = ""): LayoutManifest {
  const columns = config.columns;
  const rowsPerColumn = Math.ceil(config.questionCount / columns);
  const rowPitch = Math.min(SHEET.answers.rowPitch, 172 / Math.max(1, rowsPerColumn - 1));
  const labels = choiceLabels(config.choiceStyle, config.choiceCount, config.trueFalse);
  const columnStep = 174 / columns;
  const choicePitch = Math.min(SHEET.answers.choicePitch, (columnStep - 19) / Math.max(1, labels.length - 1));
  const radius = Math.max(1.05, Math.min(SHEET.answers.radius, rowPitch * 0.34, choicePitch * 0.32));
  const answers: ManifestBubble[] = [];
  const questions: LayoutManifest["questions"] = [];
  for (let question = 0; question < config.questionCount; question++) {
    const column = Math.floor(question / rowsPerColumn);
    const row = question % rowsPerColumn;
    const anchorX = SHEET.answers.columnAnchorX[0] - column * columnStep;
    const y = SHEET.answers.firstRowY + row * rowPitch;
    questions.push({ question, x: anchorX, y });
    labels.forEach((label, choice) => answers.push({
      question,
      choice,
      x: anchorX + SHEET.answers.firstChoiceDx - choice * choicePitch,
      y,
      radius,
      window: Math.min(rowPitch / 2, choicePitch / 2),
      label,
      value: "ABCDEF"[choice],
    }));
  }
  const code: ManifestBubble[] = [];
  for (let column = 0; column < SHEET.codeDigits; column++) {
    for (let digit = 0; digit < 10; digit++) {
      code.push({
        question: column,
        choice: digit,
        x: SHEET.code.originX + column * SHEET.code.pitch,
        y: SHEET.code.originY + SHEET.code.firstDigitDy + digit * SHEET.code.pitch,
        radius: SHEET.code.radius,
        window: SHEET.code.pitch / 2,
        label: String(digit),
        value: String(digit),
      });
    }
  }
  const m = SHEET.marks;
  return {
    version: 1,
    id,
    page: { width: SHEET.page.w, height: SHEET.page.h },
    marks: [
      { x: m.margin, y: m.margin, size: m.size },
      { x: SHEET.page.w - m.margin - m.size, y: m.margin, size: m.size },
      { x: SHEET.page.w - m.margin - m.size, y: SHEET.page.h - m.margin - m.size, size: m.size },
      { x: m.margin, y: SHEET.page.h - m.margin - m.size, size: m.size },
    ],
    qr: { ...SHEET.qr },
    answerColumns: columns,
    rowsPerColumn,
    rowPitch,
    choices: labels,
    answers,
    questions,
    code,
  };
}

export const LEGACY_LAYOUT: SheetLayout = {
  id: "",
  subject: "",
  examRound: "الدور الأول",
  examYear: 2026,
  questionCount: 50,
  choiceStyle: "arabic",
  choiceCount: 4,
  trueFalse: false,
  columns: 2,
  essayCount: 0,
  essayLines: 5,
  demoWatermark: false,
};
LEGACY_LAYOUT.manifest = buildLayoutManifest(LEGACY_LAYOUT);

export function layoutManifest(layout: SheetLayout): LayoutManifest {
  return layout.manifest ?? buildLayoutManifest(layout, layout.id);
}

export function answerColumnSeparatorX(manifest: LayoutManifest, column: number): number | null {
  if (column < 1 || column >= manifest.answerColumns) return null;

  const answersInColumn = (index: number) => manifest.answers.filter(
    (answer) => Math.floor(answer.question / manifest.rowsPerColumn) === index,
  );
  const currentColumn = answersInColumn(column - 1);
  const nextColumn = answersInColumn(column);
  if (!currentColumn.length || !nextColumn.length) return null;

  const currentColumnEdge = Math.min(...currentColumn.map((answer) => answer.x - answer.radius));
  const nextColumnEdge = Math.max(...nextColumn.map((answer) => answer.x + answer.radius));
  return (currentColumnEdge + nextColumnEdge) / 2;
}

export type Pt = { x: number; y: number };

/** Corner mark centres in mm, order TL, TR, BR, BL. */
export function markCenters(s = SHEET): Pt[] {
  const c = s.marks.margin + s.marks.size / 2;
  return [
    { x: c, y: c },
    { x: s.page.w - c, y: c },
    { x: s.page.w - c, y: s.page.h - c },
    { x: c, y: s.page.h - c },
  ];
}

/** Centre (mm) of the bubble for question q (0-based) and choice k (0..3). */
export function answerBubble(q: number, k: number, s = SHEET): Pt {
  const col = Math.floor(q / s.answers.rowsPerColumn);
  const row = q % s.answers.rowsPerColumn;
  return {
    x: s.answers.columnAnchorX[col] + s.answers.firstChoiceDx - k * s.answers.choicePitch,
    y: s.answers.firstRowY + row * s.answers.rowPitch,
  };
}

/** Centre (mm) of the student-code bubble for digit column `col` (0..7) and digit d (0..9). */
export function codeBubble(col: number, d: number, s = SHEET): Pt {
  return {
    x: s.code.originX + col * s.code.pitch,
    y: s.code.originY + s.code.firstDigitDy + d * s.code.pitch,
  };
}
