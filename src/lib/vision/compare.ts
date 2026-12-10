/** Noise-tolerant comparison of two fingerprints taken at different stages. Pure. */
import { VISION } from "@/config/app";
import type { Fingerprint } from "./types";

export type Diff = { q: number; base: string; other: string };
export type Comparison = {
  mismatch: boolean;
  confidentDiffs: Diff[];     // differences where both sides are confident
  uncertainDiffs: number;     // differences ignored because a side is ambiguous or low confidence
  k: number;
  codeStatus: "match" | "differs" | "unreadable";
};

export function compareFingerprints(base: Pick<Fingerprint, "answers" | "conf" | "code">, other: Pick<Fingerprint, "answers" | "conf" | "code">, k: number): Comparison {
  const confidentDiffs: Diff[] = [];
  let uncertainDiffs = 0;
  const n = Math.min(base.answers.length, other.answers.length);
  for (let q = 0; q < n; q++) {
    const a = base.answers[q], b = other.answers[q];
    if (a === b) continue;
    const confident = a !== "?" && b !== "?" && (base.conf[q] ?? 0) >= VISION.highConfidence && (other.conf[q] ?? 0) >= VISION.highConfidence;
    if (confident) confidentDiffs.push({ q: q + 1, base: a, other: b });
    else uncertainDiffs++;
  }
  const readable = (c: string) => /^\d+$/.test(c);
  const codeStatus = readable(base.code) && readable(other.code) ? (base.code === other.code ? "match" : "differs") : "unreadable";
  return { mismatch: confidentDiffs.length > k || codeStatus === "differs", confidentDiffs, uncertainDiffs, k, codeStatus };
}

/** Compare the digits read from the sheet with the code the observer typed. Unreadable digits are skipped. */
export function codeMatchesTyped(readCode: string, typed: string): "match" | "differs" | "unreadable" {
  if (readCode.length !== typed.length) return "differs";
  let known = 0;
  for (let i = 0; i < typed.length; i++) {
    if (/\d/.test(readCode[i])) { known++; if (readCode[i] !== typed[i]) return "differs"; }
  }
  return known >= Math.ceil(typed.length / 2) ? "match" : "unreadable";
}
