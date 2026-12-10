import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { getDb } from "@/server/db";
import { loadReceipt } from "@/server/receipt";
import { setDatabasePrincipal, withDatabaseContext } from "@/server/db-context";

export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = {
  issued: "صادرة", bound: "مربوطة باسم الطالب", submitted: "مُسلَّمة",
  control_received: "وصلت الكنترول", grading_received: "وصلت التصحيح", disputed: "قيد المراجعة",
};
const STAGE_AR: Record<string, string> = {
  committee_submit: "تسليم اللجنة", control_receive: "استلام الكنترول", grading_receive: "استلام التصحيح",
  bound: "ربط الورقة بالطالب", issued: "إصدار الورقة",
};

function fmt(ts: string | null): string {
  if (!ts) return "غير متاح";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString("ar-EG", { timeZone: "Africa/Cairo", dateStyle: "full", timeStyle: "short" });
}

export default async function ReceiptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = await withDatabaseContext(async () => {
    setDatabasePrincipal({ receiptToken: token });
    return loadReceipt(await getDb(), token);
  });
  if (!r) notFound();

  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  const url = `${proto}://${host}/r/${token}`;
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 220, color: { dark: "#0B1626", light: "#FFFFFF" } });
  const seal = r.fingerprints.find((f) => f.stage === "committee_submit")?.fingerprint_hash ?? "-";

  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <header className="card space-y-1">
        <p className="text-sm text-muted">إيصال تسليم ورقة إجابة</p>
        <h1 className="text-2xl font-bold">{r.exam_name}</h1>
        <p className="text-sm text-muted">رقم الورقة <span dir="ltr" className="font-mono text-text">{r.serial}</span></p>
      </header>

      <section className="card space-y-3" aria-label="بيانات التسليم">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm text-muted">وقت التسليم</p>
            <p className="font-semibold">{fmt(r.submitted_at)}</p>
          </div>
          <img src={qr} alt="رمز الاستجابة السريعة لهذا الإيصال" width={110} height={110} className="rounded-lg bg-white p-1" />
        </div>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div><dt className="text-muted">اللجنة</dt><dd className="font-semibold">{r.committee_name ?? "غير متاح"}</dd></div>
          <div><dt className="text-muted">كود الطالب كما كتبه</dt><dd dir="ltr" className="font-mono">{r.student_code ?? "غير متاح"}</dd></div>
          <div><dt className="text-muted">حالة الورقة</dt><dd className="font-semibold">{STATUS[r.status] ?? r.status}</dd></div>
          <div><dt className="text-muted">بصمة التسليم</dt><dd dir="ltr" className="font-mono text-xs break-all">{seal.slice(0, 16)}</dd></div>
        </dl>
        <p className="text-xs text-muted">هذه الصفحة لا تعرض اسم الطالب ولا درجته، وتُفتح فقط من الرابط المطبوع على الإيصال.</p>
      </section>

      <section className="card space-y-2" aria-label="مسار الورقة">
        <h2 className="font-bold">مسار الورقة</h2>
        <ol className="space-y-2 text-sm">
          {r.stages.map((s) => (
            <li key={s.hash} className="flex items-center justify-between gap-2 border-t border-border pt-2">
              <span>{STAGE_AR[s.stage] ?? s.stage}</span>
              <span className="text-muted">{fmt(s.ts)}</span>
              <span className={s.result === "mismatch" ? "text-danger" : s.result === "match" ? "text-success" : "text-muted"}>{s.result === "match" ? "مطابق" : s.result === "mismatch" ? "غير مطابق" : "-"}</span>
            </li>
          ))}
          {!r.stages.length && <li className="text-muted">لم يُسجَّل أي حدث بعد.</li>}
        </ol>
      </section>

      <Link href={`/r/${token}/objection`} className="btn w-full">عرض دليل الاعتراض على التسليم</Link>
    </main>
  );
}
