import { describe, it, expect } from "vitest";
import { detectAnomalies, type Ev } from "@/lib/anomaly";
const ev = (sheet: string, c: string, min: number, stage = "committee_submit", payload: Record<string, unknown> = {}): Ev => ({ sheet_id: sheet, stage, actor_id: "u", committee_id: c, ts: new Date(Date.UTC(2026, 0, 1, 8, 0) + min * 60000).toISOString(), payload });
describe("anomaly rules", () => {
  it("flags a committee that finishes far later than the median", () => {
    const e = [ev("a", "c1", 60), ev("b", "c2", 62), ev("c", "c3", 130)];
    const f = detectAnomalies(e);
    expect(f.find((x) => x.rule === "late_submission")?.committee_id).toBe("c3");
  });
  it("flags duplicate accepted scans at one stage", () => {
    expect(detectAnomalies([ev("a", "c1", 1), ev("a", "c1", 2)]).some((x) => x.rule === "duplicate_scans")).toBe(true);
  });
  it("flags repeated mismatches in a committee but not a single one", () => {
    const mm = (s: string) => ev(s, "c1", 5, "control_receive", { result: "mismatch" });
    expect(detectAnomalies([mm("a")]).some((x) => x.rule === "repeated_mismatch")).toBe(false);
    expect(detectAnomalies([mm("a"), mm("b")]).some((x) => x.rule === "repeated_mismatch")).toBe(true);
  });
  it("flags an unusual gap between scans", () => {
    const e = [0, 1, 2, 3, 4, 40].map((m, i) => ev("s" + i, "c1", m));
    expect(detectAnomalies(e).find((x) => x.rule === "scan_gap")?.detail.afterScan).toBe(5);
  });
  it("is quiet on regular activity", () => {
    expect(detectAnomalies([0, 1, 2, 3, 4].map((m, i) => ev("s" + i, "c1", m)))).toEqual([]);
  });
});
