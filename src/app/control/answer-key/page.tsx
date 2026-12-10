"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { choiceLabels, type SheetLayout } from "@/config/sheet";
import { AppShell } from "@/components/AppShell";

type Layout = SheetLayout & { answerKey: string | null };

export default function ControlAnswerKey() {
  const [layouts, setLayouts] = useState<Layout[]>([]);
  const [layoutId, setLayoutId] = useState("");
  const [answers, setAnswers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const selected = layouts.find((layout) => layout.id === layoutId) ?? null;

  const load = useCallback(async () => {
    const response = await fetch("/api/control/layouts");
    if (response.status === 401 || response.status === 403) {
      if (response.status === 401) window.location.href = "/login";
      else setError("لا يوجد امتحان مرتبط بحساب الكنترول.");
      return;
    }
    if (!response.ok) { setError("تعذر تحميل المواد."); return; }
    const data = await response.json() as { layouts: Layout[] };
    setLayouts(data.layouts);
    setLayoutId((current) => current && data.layouts.some((l) => l.id === current) ? current : data.layouts[0]?.id ?? "");
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!selected) { setAnswers([]); return; }
    setAnswers(selected.answerKey ? [...selected.answerKey] : Array(selected.questionCount).fill(""));
    setNotice("");
  }, [selected?.id, selected?.answerKey, selected?.questionCount]);

  const labels = useMemo(
    () => selected ? choiceLabels(selected.choiceStyle, selected.choiceCount, selected.trueFalse) : [],
    [selected],
  );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    if (answers.length !== selected.questionCount || answers.some((answer) => !answer)) {
      setError("أكمل إجابة كل أسئلة الاختيار قبل الحفظ.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/control/answer-key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ layoutId: selected.id, answerKey: answers.join("") }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error === "key_already_set"
          ? "تم حفظ مفتاح الإجابة مسبقًا. لا يمكن تغييره من شاشة الكنترول."
          : result.error === "wrong_answer_count"
            ? "عدد الإجابات لا يطابق عدد الأسئلة المحدد."
            : result.error === "bad_answer_choice"
              ? "يوجد اختيار لا ينتمي إلى بدائل هذا النموذج."
            : result.error === "exam_approved"
              ? "تم اعتماد الامتحان؛ لا يمكن تعديل مفتاح الإجابة."
            : "تعذر حفظ مفتاح الإجابة.");
        return;
      }
      setNotice(result.alreadySet
        ? "مفتاح الإجابة محفوظ بالفعل."
        : `تم حفظ المفتاح. أعاد النظام تصحيح ${result.graded} ورقة وصلت لمرحلة التصحيح.`);
      await load();
    } catch { setError("تعذر الاتصال بالخادم."); }
    finally { setBusy(false); }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  return (
    <AppShell active="control" eyebrow="إدخال النموذج" title="كنترول الامتحان">
    <div className="mx-auto max-w-5xl space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-muted">اختر المادة وأدخل نموذج الإجابة المعتمد مرة واحدة.</p>
        </div>
        <div className="flex gap-2">
          <a className="btn" href="/receive/control_receive">استلام أوراق الكنترول</a>
          <button className="btn" onClick={logout}>تسجيل الخروج</button>
        </div>
      </header>

      {error && <p role="alert" className="card text-danger">{error}</p>}
      {notice && <p role="status" className="card text-success">{notice}</p>}
      {!layouts.length && !error && <p className="card text-muted">لا توجد مواد مطبوعة حتى الآن. اطلب من مدير النظام إصدار أوراق المادة أولًا.</p>}

      {selected && (
        <form className="space-y-4" onSubmit={(e) => void submit(e)}>
          <section className="card space-y-3">
            <label className="label" htmlFor="layout">المادة / نموذج الورقة</label>
            <select id="layout" className="field" value={layoutId} onChange={(e) => setLayoutId(e.target.value)}>
              {layouts.map((layout) => (
                <option key={layout.id} value={layout.id}>
                  {layout.subject} · {layout.questionCount} اختيار · {layout.essayCount} مقالي
                  {layout.answerKey ? " · تم إدخال المفتاح" : " · بانتظار المفتاح"}
                </option>
              ))}
            </select>
            <p className="text-sm text-muted">
              {selected.questionCount} سؤال اختيار · الاختيارات {labels.join("، ")}
              {selected.trueFalse ? " · صح / خطأ" : ""}
              {selected.essayCount > 0 && ` · ${selected.essayCount} سؤال مقالي (${selected.essayLines} سطور لكل سؤال)`}
            </p>
            {selected.essayCount > 0 && <p className="text-sm text-warn">الأسئلة المقالية تُراجع يدويًا؛ التصحيح الآلي يشمل الاختيار فقط.</p>}
          </section>

          <section className="card space-y-4">
            <h2 className="font-bold">مفتاح الإجابة · {selected.questionCount} سؤال</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: selected.questionCount }, (_, index) => (
                <fieldset key={index} className="rounded-xl border border-border p-3" disabled={!!selected.answerKey}>
                  <legend className="px-1 text-sm font-bold">السؤال {index + 1}</legend>
                  <div className="flex flex-wrap gap-2">
                    {labels.map((label, choiceIndex) => {
                      const value = "ABCDEF"[choiceIndex];
                      return (
                        <label key={value} className={`inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1 rounded-lg border px-3 text-sm ${answers[index] === value ? "border-success bg-success/15 text-success" : "border-border"}`}>
                          <input
                            className="sr-only"
                            type="radio"
                            name={`answer-${index}`}
                            value={value}
                            checked={answers[index] === value}
                            onChange={() => setAnswers((current) => current.map((item, i) => i === index ? value : item))}
                            required={!selected.answerKey}
                          />
                          {label}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              ))}
            </div>
            {selected.answerKey
              ? <p className="text-sm text-success">تم إدخال المفتاح لهذا النموذج. التغيير يتطلب مراجعة مدير النظام.</p>
              : <button className="btn btn-primary w-full sm:w-auto" disabled={busy}>{busy ? "جارٍ الحفظ والتصحيح..." : "حفظ المفتاح وبدء التصحيح الآلي"}</button>}
          </section>
        </form>
      )}
    </div>
    </AppShell>
  );
}
