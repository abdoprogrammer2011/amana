"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/AppShell";

type ExamOption = { id: string; name: string; status: string };
type CommitteeSummary = {
  id: string;
  name: string;
  printed: number;
  distributed: number;
  submitted: number;
  received_control: number;
  received_grading: number;
  event_count: number;
  silent: boolean;
};
type ReconciliationData = {
  exam: { id: string; name: string; status: string; submissionDeadline: string | null };
  totals: {
    count: number;
    printed: number;
    distributed: number;
    submitted: number;
    received_control: number;
    received_grading: number;
    silent_committees: number;
  };
  committees: CommitteeSummary[];
  page: number;
  pageSize: number;
  pageCount: number;
  at: string;
};
const STAGES = [
  { field: "printed", label: "صادرة / مطبوعة" },
  { field: "distributed", label: "موزعة" },
  { field: "submitted", label: "مُسلّمة" },
  { field: "received_control", label: "وصلت الكنترول" },
  { field: "received_grading", label: "وصلت التصحيح" },
] as const;
const STAGE_FIELD = ["printed", "distributed", "submitted", "received_control", "received_grading"] as const;

function localDateTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function gaps(row: CommitteeSummary): string[] {
  const counts = STAGE_FIELD.map((field) => row[field]);
  const labels = ["الإصدار والتوزيع", "التوزيع والتسليم", "التسليم والكنترول", "الكنترول والتصحيح"];
  return labels.flatMap((label, index) => {
    const difference = counts[index] - counts[index + 1];
    if (difference > 0) return [`${label}: ${difference} ورقة`];
    if (difference < 0) return [`زيادة غير متسقة بين ${label}: ${Math.abs(difference)} ورقة`];
    return [];
  });
}

export default function Reconciliation() {
  const [exams, setExams] = useState<ExamOption[]>([]);
  const [examId, setExamId] = useState("");
  const [data, setData] = useState<ReconciliationData | null>(null);
  const [canSetDeadline, setCanSetDeadline] = useState(false);
  const [deadline, setDeadline] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [busyCommittee, setBusyCommittee] = useState("");
  const [savingDeadline, setSavingDeadline] = useState(false);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const requestIds = useRef(new Map<string, string>());

  const load = useCallback(async () => {
    if (!examId) return;
    setError("");
    try {
      const response = await fetch(`/api/admin/reconciliation?examId=${encodeURIComponent(examId)}&page=${page}&pageSize=25`);
      if (response.status === 401 || response.status === 403) { window.location.href = "/login"; return; }
      const result = await response.json() as ReconciliationData & { error?: string };
      if (!response.ok) throw new Error(result.error ?? "تعذر تحميل المصالحة.");
      setData(result);
      setDeadline(localDateTime(result.exam.submissionDeadline));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تحميل المصالحة.");
    }
  }, [examId, page]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [examResponse, meResponse] = await Promise.all([fetch("/api/admin/exams"), fetch("/api/auth/me")]);
        if (examResponse.status === 401 || examResponse.status === 403) { window.location.href = "/login"; return; }
        if (!examResponse.ok) throw new Error("تعذر تحميل الامتحانات.");
        const result = await examResponse.json() as { exams: ExamOption[] };
        const me = meResponse.ok ? await meResponse.json() : null;
        if (!active) return;
        setExams(result.exams);
        setCanSetDeadline(["admin", "super_admin"].includes(me?.user?.role));
        const requested = new URLSearchParams(window.location.search).get("examId");
        setExamId(result.exams.find((item) => item.id === requested)?.id ?? result.exams[0]?.id ?? "");
        if (!result.exams.length) setError("لا توجد امتحانات متاحة ضمن نطاق حسابك.");
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "تعذر تحميل الامتحانات.");
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function saveDeadline(event: React.FormEvent) {
    event.preventDefault();
    if (!examId) return;
    setSavingDeadline(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/reconciliation", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "set_deadline",
          examId,
          deadline: deadline ? new Date(deadline).toISOString() : null,
        }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "تعذر حفظ الموعد.");
      setNotice("تم حفظ موعد التسليم المتوقع.");
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر حفظ الموعد.");
    } finally {
      setSavingDeadline(false);
    }
  }

  async function recordDistribution(event: React.FormEvent, committee: CommitteeSummary) {
    event.preventDefault();
    const quantity = Number(quantities[committee.id]);
    if (!Number.isInteger(quantity) || quantity < 1) {
      setError("أدخل عددًا صحيحًا موجبًا للأوراق الموزعة.");
      return;
    }
    const requestId = requestIds.current.get(committee.id) ?? crypto.randomUUID();
    requestIds.current.set(committee.id, requestId);
    setBusyCommittee(committee.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/reconciliation", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "distribute", requestId, examId, committeeId: committee.id, quantity }),
      });
      const result = await response.json() as { error?: string; distributed?: number; issued?: number };
      if (!response.ok) {
        if (response.status < 500) requestIds.current.delete(committee.id);
        if (result.error === "distribution_exceeds_issued") {
          throw new Error(`لا يمكن تجاوز عدد الأوراق الصادرة (${result.issued})؛ الموزع حاليًا ${result.distributed}.`);
        }
        throw new Error(result.error ?? "تعذر تسجيل التوزيع.");
      }
      requestIds.current.delete(committee.id);
      setQuantities((current) => ({ ...current, [committee.id]: "" }));
      setNotice(`تم تسجيل التوزيع. إجمالي الموزع: ${result.distributed}.`);
      void load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر الاتصال بالخادم؛ أعد المحاولة لتكرار نفس الطلب بأمان.");
    } finally {
      setBusyCommittee("");
    }
  }

  return (
    <AppShell active="reconciliation" eyebrow="متابعة الأوراق" title="مصالحة اللجان">
    <div dir="rtl" className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted">تابع أعداد الأوراق من الإصدار حتى وصولها للتصحيح، مع تسجيل التوزيع الفعلي لكل لجنة.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className="sr-only" htmlFor="reconciliation-exam">اختيار الامتحان</label>
          <select id="reconciliation-exam" className="field min-w-56" value={examId} onChange={(event) => { setData(null); setPage(1); setExamId(event.target.value); }}>
            {exams.map((exam) => <option key={exam.id} value={exam.id}>{exam.name}</option>)}
          </select>
          <Link className="btn" href="/dashboard">رجوع للوحة</Link>
        </div>
      </header>

      {error && <p role="alert" className="card border-danger/40 text-danger">{error}</p>}
      {notice && <p role="status" className="card border-success/40 text-success">{notice}</p>}
      {!data && !error && <p role="status" className="card text-muted">جارٍ تحميل بيانات المصالحة...</p>}
      {data && <>
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" aria-label="إجمالي المراحل">
          {STAGES.map((stage) => (
            <article key={stage.field} className="card">
              <h2 className="text-sm text-muted">{stage.label}</h2>
              <p className="mt-1 text-2xl font-bold tabular-nums">{data.totals[stage.field]}</p>
            </article>
          ))}
        </section>

        <section className="card space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-bold">تنبيه اللجان الصامتة</h2>
              <p className="text-sm text-muted">
                {data.exam.submissionDeadline
                  ? `الموعد المتوقع: ${new Date(data.exam.submissionDeadline).toLocaleString("ar-EG", { timeZone: "Africa/Cairo" })}`
                  : "حدد موعد التسليم المتوقع لتفعيل التنبيه."}
              </p>
            </div>
            {canSetDeadline && data.exam.status !== "approved" && (
              <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => void saveDeadline(event)}>
                <div>
                  <label className="label" htmlFor="submission-deadline">آخر موعد متوقع للتسليم</label>
                  <input id="submission-deadline" className="field" type="datetime-local" value={deadline} onChange={(event) => setDeadline(event.target.value)} />
                </div>
                <button className="btn btn-primary" disabled={savingDeadline}>{savingDeadline ? "جارٍ الحفظ..." : "حفظ الموعد"}</button>
              </form>
            )}
          </div>
          {!data.exam.submissionDeadline
            ? <p className="text-sm text-muted">لن تُفعّل تنبيهات الصمت قبل تحديد الموعد المتوقع.</p>
            : data.totals.silent_committees > 0
              ? <p className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-danger" role="status">تنبيه: {data.totals.silent_committees} لجنة تجاوزت الموعد ولم تسجل أي حدث.</p>
              : <p className="text-sm text-success">لا توجد لجان صامتة بعد الموعد المحدد.</p>}
        </section>

        <section className="card space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold">المصالحة حسب اللجنة ({data.totals.count})</h2>
            <p className="text-sm text-muted">تحديث: {new Date(data.at).toLocaleTimeString("ar-EG", { timeZone: "Africa/Cairo" })}</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[72rem] text-sm">
              <thead className="text-muted">
                <tr>
                  <th scope="col" className="p-2 text-start">اللجنة</th>
                  {STAGES.map((stage) => <th scope="col" key={stage.field} className="p-2 text-center">{stage.label}</th>)}
                  <th scope="col" className="p-2 text-start">الفجوات</th>
                  <th scope="col" className="p-2 text-start">تسجيل توزيع</th>
                </tr>
              </thead>
              <tbody>
                {data.committees.map((committee) => {
                  const differences = gaps(committee);
                  const remaining = committee.printed - committee.distributed;
                  return (
                    <tr key={committee.id} className={`border-t border-border ${differences.length || committee.silent ? "bg-warn/5" : ""}`}>
                      <th scope="row" className="p-2 text-start font-semibold">{committee.name}</th>
                      {STAGE_FIELD.map((field) => <td key={field} className="p-2 text-center tabular-nums">{committee[field]}</td>)}
                      <td className="p-2">
                        {committee.silent && <span className="mb-1 inline-block rounded bg-danger/10 px-2 py-1 text-danger">صامتة</span>}
                        {differences.length
                          ? <ul className="space-y-1 text-warn">{differences.map((difference) => <li key={difference}>{difference}</li>)}</ul>
                          : <span className="text-success">متطابقة</span>}
                      </td>
                      <td className="p-2">
                        <form className="flex min-w-52 gap-2" onSubmit={(event) => void recordDistribution(event, committee)}>
                          <label className="sr-only" htmlFor={`distribution-${committee.id}`}>عدد الأوراق المراد توزيعها للجنة {committee.name}</label>
                          <input
                            id={`distribution-${committee.id}`}
                            className="field min-w-20"
                            type="number"
                            min={1}
                            max={Math.min(10000, Math.max(1, remaining))}
                            step={1}
                            value={quantities[committee.id] ?? ""}
                            onChange={(event) => setQuantities((current) => ({ ...current, [committee.id]: event.target.value }))}
                            disabled={remaining <= 0 || data.exam.status === "approved"}
                          />
                          <button
                            className="btn min-h-11"
                            disabled={remaining <= 0 || data.exam.status === "approved" || busyCommittee === committee.id}
                          >
                            {busyCommittee === committee.id ? "جارٍ..." : "تسجيل"}
                          </button>
                        </form>
                      </td>
                    </tr>
                  );
                })}
                {!data.committees.length && <tr><td colSpan={8} className="p-4 text-center text-muted">لا توجد لجان في هذا النطاق.</td></tr>}
              </tbody>
            </table>
          </div>
          <nav className="flex items-center justify-between gap-3 border-t border-border pt-3" aria-label="صفحات اللجان">
            <button className="btn" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1}>السابق</button>
            <p aria-live="polite" className="text-sm text-muted">صفحة {data.page} من {Math.max(1, data.pageCount)}</p>
            <button className="btn" onClick={() => setPage((current) => Math.min(data.pageCount, current + 1))} disabled={page >= data.pageCount}>التالي</button>
          </nav>
        </section>
      </>}
    </div>
    </AppShell>
  );
}
