/** Anomaly rules over custody events. Pure: input rows in, findings out. Thresholds are parameters, nothing is hardcoded to demo data. */
export type Ev = { sheet_id: string; stage: string; actor_id: string; committee_id: string | null; ts: string; payload: Record<string, unknown> };
export type Finding = { rule: "duplicate_scans" | "late_submission" | "repeated_mismatch" | "scan_gap"; severity: "low" | "medium" | "high"; committee_id: string | null; detail: Record<string, unknown> };
export type Params = { lateFactor: number; lateMinMinutes: number; mismatchLimit: number; gapFactor: number; gapMinSeconds: number };
export const DEFAULTS: Params = { lateFactor: 1.5, lateMinMinutes: 20, mismatchLimit: 2, gapFactor: 5, gapMinSeconds: 300 };

const median = (a: number[]) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const t = (e: Ev) => Date.parse(e.ts);

export function detectAnomalies(events: Ev[], p: Params = DEFAULTS): Finding[] {
  const out: Finding[] = [];
  // 1. the same sheet scanned twice at the same stage
  const seen = new Map<string, number>();
  for (const e of events) { const k = e.sheet_id + "|" + e.stage; seen.set(k, (seen.get(k) ?? 0) + 1); }
  for (const [k, n] of seen) {
    const [sheet, stage] = k.split("|");
    const accepted = events.filter((e) => e.sheet_id === sheet && e.stage === stage && (e.payload.result === undefined || e.payload.result === "match")).length;
    if (accepted > 1) out.push({ rule: "duplicate_scans", severity: "medium", committee_id: events.find((e) => e.sheet_id === sheet)?.committee_id ?? null, detail: { sheet, stage, count: n } });
  }
  // 2. committee finished (last submit) much later than the median committee
  const submits = events.filter((e) => e.stage === "committee_submit" && e.committee_id);
  const last = new Map<string, number>();
  for (const e of submits) last.set(e.committee_id!, Math.max(last.get(e.committee_id!) ?? 0, t(e)));
  if (last.size >= 3) {
    const start = Math.min(...submits.map(t));
    const durs = [...last.values()].map((v) => (v - start) / 60000);
    const med = median(durs);
    for (const [c, v] of last) {
      const d = (v - start) / 60000;
      if (d > med * p.lateFactor && d - med >= p.lateMinMinutes) out.push({ rule: "late_submission", severity: "medium", committee_id: c, detail: { minutes: Math.round(d), medianMinutes: Math.round(med) } });
    }
  }
  // 3. repeated mismatches in one committee
  const mm = new Map<string, Set<string>>();
  for (const e of events) if (e.payload.result === "mismatch" && e.committee_id) { if (!mm.has(e.committee_id)) mm.set(e.committee_id, new Set()); mm.get(e.committee_id)!.add(e.sheet_id); }
  for (const [c, sheets] of mm) if (sheets.size >= p.mismatchLimit) out.push({ rule: "repeated_mismatch", severity: "high", committee_id: c, detail: { sheets: sheets.size } });
  // 4. unusual gap between consecutive submit scans in one committee
  const byC = new Map<string, number[]>();
  for (const e of submits) { if (!byC.has(e.committee_id!)) byC.set(e.committee_id!, []); byC.get(e.committee_id!)!.push(t(e)); }
  for (const [c, ts] of byC) {
    ts.sort((a, b) => a - b);
    const gaps = ts.slice(1).map((v, i) => (v - ts[i]) / 1000);
    if (gaps.length < 3) continue;
    const med = median(gaps);
    gaps.forEach((g, i) => { if (g > med * p.gapFactor && g >= p.gapMinSeconds) out.push({ rule: "scan_gap", severity: "low", committee_id: c, detail: { seconds: Math.round(g), medianSeconds: Math.round(med), afterScan: i + 1 } }); });
  }
  return out;
}
