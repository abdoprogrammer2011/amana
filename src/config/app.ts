/** Tunable behaviour that is not sheet geometry. Environment overrides are read in server code only. */
export const VISION = {
  /** Canonical warp resolution, pixels per millimetre. */
  pxPerMm: 4,
  /** Inner disc radius used to read fill, as a fraction of the printed bubble radius. */
  innerFraction: 0.62,
  /** Marked / ambiguous cut-offs when the adaptive step cannot separate two clusters. */
  fallbackMarked: 0.5,
  /** A bubble below `ambiguousRatio * markedThreshold` is unmarked, between is ambiguous. */
  ambiguousRatio: 0.6,
  /** Minimum distance between cluster means (fill ratio) to trust the adaptive split. */
  minClusterGap: 0.25,
  /** More ambiguous questions than this makes the read low quality (re-scan). */
  maxAmbiguousQuestions: 5,
  /** Min share of printed outline pixels found where the grid says they are (registration check). */
  minRegistration: 0.45,
  /** Per-question confidence needed on both sides for a difference to count as a mismatch. */
  highConfidence: 0.6,
} as const;

export const COMPARE = {
  /** Default K: more than K confident differences means mismatch. Overridden by MISMATCH_K. */
  defaultK: 2,
} as const;
