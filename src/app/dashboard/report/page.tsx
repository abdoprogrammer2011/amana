"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";

type Data = {
  exam: { id?: string; name: string; status: string; approved_at: string | null; has_key: boolean };
  committees: { id: string; name: string; bound: number; submitted: number; control: number; grading: number; closed_at: string | null; open_flags: number }[];
  flags: { id: string; type: string; severity: string; status: string; committee_id: string | null; serial: string | null; created_at: string }[];
  anomalies: { rule: string; severity: string; committee_id: string | null; detail: Record<string, unknown> }[];
  grades: { n: number; avg: number };
  eventCount: number;
  at: string;
};
const RULE: Record<string, string> = { duplicate_scans: "مسح مكرر", late_submission: "تسليم متأخر عن وسيط اللجان", repeated_mismatch: "عدم تطابق متكرر", scan_gap: "فجوة غير معتادة بين المسحات" };
const STATUS: Record<string, string> = { open: "مفتوح", approved: "معتمد" };

export default function Report() {
  const [d, setD] = useState<Data | null>(null);
  const [chain, setChain] = useState("");
  const [examId, setExamId] = useState("");
  const [exams, setExams] = useState<{ id: string; name: string; status: string }[]>([]);
  const [canVerify, setCanVerify] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    if (!examId) return;
    const r = await fetch(`/api/admin/overview?examId=${encodeURIComponent(examId)}`);
    if (r.status === 401 || r.status === 403) { window.location.href = "/login"; return; }
    if (r.ok) setD(await r.json());
    else setError("تعذر تحميل التقرير لهذا الامتحان أو لا تملك صلاحية الوصول إليه.");
  }, [examId]);
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [examResponse, meResponse] = await Promise.all([fetch("/api/admin/exams"), fetch("/api/auth/me")]);
        if (examResponse.status === 401 || examResponse.status === 403) { window.location.href = "/login"; return; }
        const result = await examResponse.json() as { exams: { id: string; name: string; status: string }[] };
        const me = meResponse.ok ? await meResponse.json() : null;
        if (!active) return;
        setExams(result.exams);
        setCanVerify(me?.user?.role === "super_admin" || me?.user?.role === "admin");
        if (!result.exams.length) {
          setError("لا توجد امتحانات متاحة ضمن نطاق حسابك.");
          return;
        }
        const requested = new URLSearchParams(window.location.search).get("examId");
        setExamId(result.exams.find((exam) => exam.id === requested)?.id ?? result.exams[0]?.id ?? "");
      } catch {
        if (active) setError("تعذر تحميل قائمة الامتحانات.");
      }
    })();
    return () => { active = false; };
  }, []);
  useEffect(() => { if (examId) { setD(null); void load(); } }, [examId, load]);
  async function verify() {
    const r = await (await fetch(`/api/admin/verify-chain?examId=${encodeURIComponent(examId)}`, { method: "POST" })).json();
    setChain(r.ok ? `سليمة (${r.count} حدث)` : `تلاعب عند الحدث ${r.brokenAt + 1}`);
  }
  if (!d) return <main className="p-6 text-muted">{error || "جارٍ التحميل..."}</main>;
  const open = d.flags.filter((f) => f.status === "open");
  const bySeverity = ["high", "medium", "low"].map((s) => ({ s, n: open.filter((f) => f.severity === s).length }));
  return (
    <AppShell active="report" eyebrow="وثائق الامتحان" title="التقرير المطبوع">
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="no-print flex flex-wrap gap-2">
        <label className="sr-only" htmlFor="report-exam">اختيار الامتحان</label>
        <select id="report-exam" className="field max-w-sm" value={examId} onChange={(event) => {
          setD(null);
          setExamId(event.target.value);
          window.history.replaceState(null, "", `/dashboard/report?examId=${encodeURIComponent(event.target.value)}`);
        }}>
          {exams.map((exam) => <option key={exam.id} value={exam.id}>{exam.name}</option>)}
        </select>
        <button className="btn" onClick={() => window.print()}>طباعة / حفظ PDF</button>
        {canVerify && <button className="btn" onClick={verify}>التحقق من السلسلة</button>}
        <Link className="btn" href="/dashboard">رجوع للوحة</Link>
      </div>
      <header className="space-y-1 border-b border-border pb-3">
        <h2 className="text-2xl font-bold">تقرير امتحان: {d.exam.name}</h2>
        <p className="text-sm text-muted">الحالة: {STATUS[d.exam.status] ?? d.exam.status} · تاريخ التقرير: {new Date(d.at).toLocaleString("ar-EG", { timeZone: "Africa/Cairo", dateStyle: "full", timeStyle: "short" })}</p>
        <p className="text-sm text-muted">أحداث السلسلة: {d.eventCount} · درجات محسوبة: {d.grades.n} · متوسط الدرجة: {d.grades.n ? d.grades.avg.toFixed(1) : "-"} · مفتاح الإجابة: {d.exam.has_key ? "مرفوع" : "غير مرفوع"}</p>
        {chain && <p className="text-sm font-semibold">فحص السلسلة: {chain}</p>}
      </header>

      <section>
        <h2 className="mb-2 font-bold">اللجان</h2>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-muted"><tr><th className="p-2 text-start">اللجنة</th><th className="p-2">مربوط</th><th className="p-2">مُسلَّم</th><th className="p-2">كنترول</th><th className="p-2">تصحيح</th><th className="p-2">بلاغات مفتوحة</th><th className="p-2">الإغلاق</th></tr></thead>
          <tbody>{d.committees.map((c) => (<tr key={c.id} className="border-t border-border"><td className="p-2">{c.name}</td><td className="p-2 text-center">{c.bound}</td><td className="p-2 text-center">{c.submitted}</td><td className="p-2 text-center">{c.control}</td><td className="p-2 text-center">{c.grading}</td><td className="p-2 text-center">{c.open_flags}</td><td className="p-2 text-center">{c.closed_at ? "مغلقة" : "مفتوحة"}</td></tr>))}</tbody>
        </table></div>
      </section>

      <section>
        <h2 className="mb-2 font-bold">البلاغات المفتوحة ({open.length})</h2>
        <p className="text-sm">عالية: {bySeverity[0].n} · متوسطة: {bySeverity[1].n} · منخفضة: {bySeverity[2].n}</p>
        {open.length > 0 && (
          <div className="mt-2 overflow-x-auto"><table className="w-full text-sm"><thead className="text-muted"><tr><th className="p-2 text-start">النوع</th><th className="p-2 text-start">الخطورة</th><th className="p-2 text-start">الورقة</th><th className="p-2 text-start">اللجنة</th></tr></thead>
            <tbody>{open.map((f) => (<tr key={f.id} className="border-t border-border"><td className="p-2">{f.type}</td><td className="p-2">{f.severity}</td><td className="p-2 font-mono" dir="ltr">{f.serial ?? "-"}</td><td className="p-2">{f.committee_id ?? "-"}</td></tr>))}</tbody>
          </table></div>
        )}
      </section>

      <section>
        <h2 className="mb-2 font-bold">كشف الشذوذ</h2>
        {d.anomalies.length ? <ul className="list-inside list-disc break-words text-sm">{d.anomalies.map((a, i) => <li key={i}>{RULE[a.rule] ?? a.rule} · {a.committee_id ?? "-"} · {JSON.stringify(a.detail)}</li>)}</ul> : <p className="text-sm text-muted">لا شذوذ.</p>}
      </section>

      <section className="grid grid-cols-2 gap-6 pt-8 text-sm">
        <div className="border-t border-border pt-2">رئيس الكنترول</div>
        <div className="border-t border-border pt-2">مدير الامتحان</div>
      </section>
    </div>
    </AppShell>
  );
}
