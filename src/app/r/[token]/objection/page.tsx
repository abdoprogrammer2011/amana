import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db";
import { differingQuestions, loadReceipt } from "@/server/receipt";
import { setDatabasePrincipal, withDatabaseContext } from "@/server/db-context";

export const dynamic = "force-dynamic";

const STAGE_AR: Record<string, string> = {
  committee_submit: "تسليم اللجنة", control_receive: "استلام الكنترول", grading_receive: "استلام التصحيح",
  bound: "ربط الورقة بالطالب", issued: "إصدار الورقة",
};

export default async function ObjectionPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = await withDatabaseContext(async () => {
    setDatabasePrincipal({ receiptToken: token });
    return loadReceipt(await getDb(), token);
  });
  if (!r) notFound();

  const base = r.fingerprints.find((f) => f.stage === "committee_submit");
  const rows = r.fingerprints.map((f) => ({
    ...f,
    diffs: base && f.id !== base.id ? differingQuestions(base.answers, f.answers) : [],
    lowConfidence: f.conf.map((c, i) => (c < 0.6 ? i + 1 : 0)).filter((n) => n > 0),
  }));

  return (
    <main className="mx-auto max-w-2xl space-y-4 p-4">
      <header className="card space-y-1">
        <p className="text-sm text-muted">دليل الاعتراض</p>
        <h1 className="text-2xl font-bold">ورقة {r.serial}</h1>
        <p className="text-sm text-muted">{r.exam_name} · {r.committee_name ?? "لجنة غير معروفة"} · كود الطالب <span dir="ltr" className="font-mono">{r.student_code ?? "-"}</span></p>
      </header>

      <section className="card space-y-3" aria-label="البصمات المسجلة">
        <h2 className="font-bold">البصمات المسجلة لكل مرحلة</h2>
        {rows.map((f) => (
          <article key={f.id} className="space-y-2 rounded-xl border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="font-semibold">{STAGE_AR[f.stage] ?? f.stage}{f.attempt > 1 ? ` · محاولة ${f.attempt}` : ""}</span>
              <span className="text-muted">ثقة {Math.round(f.confidence * 100)}%</span>
            </div>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <div><dt className="text-muted">كود الطالب المقروء</dt><dd dir="ltr" className="font-mono">{f.code_digits}</dd></div>
              <div><dt className="text-muted">بصمة الإجابات</dt><dd dir="ltr" className="font-mono text-xs break-all">{f.fingerprint_hash.slice(0, 24)}</dd></div>
            </dl>
            <p dir="ltr" className="break-all font-mono text-xs leading-5 tracking-wider">{f.answers || "-"}</p>
            {f.diffs.length > 0 && <p className="text-sm text-danger">اختلاف عن التسليم في السؤال: {f.diffs.join("، ")}</p>}
            {f.lowConfidence.length > 0 && <p className="text-sm text-warn">قراءة غير مؤكدة في السؤال: {f.lowConfidence.join("، ")}</p>}
            {f.image_id && (
              <a href={`/api/receipt/${token}/image/${f.image_id}`} className="btn !min-h-11" target="_blank" rel="noreferrer">فتح صورة الورقة عند هذه المرحلة</a>
            )}
          </article>
        ))}
        {!rows.length && <p className="text-sm text-muted">لا توجد بصمات مسجلة لهذه الورقة.</p>}
      </section>

      <section className="card space-y-2" aria-label="سلسلة الحيازة">
        <h2 className="font-bold">سلسلة الحيازة</h2>
        <ul className="space-y-1 text-sm">
          {r.stages.map((s) => (
            <li key={s.hash} className="border-t border-border pt-1">
              <span className="font-semibold">{STAGE_AR[s.stage] ?? s.stage}</span>
              <span dir="ltr" className="block break-all font-mono text-xs text-muted">{s.hash}</span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted">كل حدث موقَّع بمفتاح اللجنة ومربوط بالحدث السابق؛ أي تعديل يكسر السلسلة ويظهر في لوحة المتابعة.</p>
      </section>

      <Link href={`/r/${token}`} className="btn w-full">رجوع إلى الإيصال</Link>
      <a href={`/api/receipt/${token}/objection.pdf`} className="btn w-full btn-primary" download>تنزيل تقرير الاعتراض PDF</a>
    </main>
  );
}
