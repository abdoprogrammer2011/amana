"use client";
import { use, useRef, useState } from "react";
import { IconAlert, IconCamera, IconCheck, IconLogout } from "@/components/Icons";
import { processPhoto, photoErrorText } from "@/lib/client/scan";
import { getBundledPublicKeys } from "@/lib/crypto/sign";
import { newClientId } from "@/lib/client/db";
import { AppShell } from "@/components/AppShell";

type Result = { ok: boolean; code: string; serial?: string; diffs?: { q: number; base: string; other: string }[]; diffCount?: number; uncertain?: number; k?: number; flag?: string; grade?: { score: number; total: number; essayCount?: number }; codeVsTyped?: string; rescan?: boolean; rescanAllowed?: boolean };
const TITLE: Record<string, string> = { control_receive: "استلام الكنترول", grading_receive: "استلام التصحيح" };
const L: Record<string, string> = { A: "أ", B: "ب", C: "ج", D: "د", "-": "فارغ", "*": "متعدد", "?": "غير واضح" };
const HEAD: Record<string, string> = { match: "مطابقة: الورقة سليمة", mismatch: "عدم تطابق: افتح بلاغاً", low_quality: "الجودة ضعيفة: أعد التصوير", duplicate_scan: "تم استلام هذه الورقة من قبل", forged: "توقيع مزوّر", out_of_order: "ورقة لم تمر بالمرحلة السابقة", unknown_serial: "رقم تسلسلي غير معروف" };

export default function Receive({ params }: { params: Promise<{ stage: string }> }) {
  const { stage } = use(params);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const [msg, setMsg] = useState("");
  const [log, setLog] = useState<{ serial: string; code: string }[]>([]);
  const ref = useRef<HTMLInputElement>(null);

  async function onFile(f: File | undefined) {
    if (!f) return;
    setBusy(true); setRes(null); setMsg("");
    const r = await processPhoto(f, getBundledPublicKeys());
    if (!r.ok) { setMsg(photoErrorText[r.reason]); setBusy(false); return; }
    const fd = new FormData();
    fd.set("data", JSON.stringify({ clientId: newClientId(), payload: r.payload, fingerprint: r.scan.fingerprint }));
    fd.set("image", r.evidence, "sheet.jpg");
    try {
      const resp = await fetch(`/api/receive/${stage}`, { method: "POST", body: fd });
      if (resp.status === 401) { window.location.href = "/login"; return; }
      if (resp.status === 403) { setMsg("هذا الحساب لا يملك صلاحية هذه الشاشة."); setBusy(false); return; }
      const j: Result = await resp.json();
      setRes(j);
      if (j.serial) setLog((l) => [{ serial: j.serial!, code: j.code }, ...l].slice(0, 8));
    } catch { setMsg("لا يوجد اتصال بالخادم. هذه الشاشة تحتاج إنترنت."); }
    setBusy(false);
    if (ref.current) ref.current.value = "";
  }
  async function logout() { await fetch("/api/auth/logout", { method: "POST" }); window.location.href = "/login"; }

  const good = res?.ok;
  return (
    <AppShell active="control" eyebrow="استلام الورق" title={TITLE[stage] ?? "استلام"}>
    <div className="mx-auto max-w-md space-y-4">
      <section className="card space-y-3">
        <p className="text-sm text-muted">صوّر الورقة كاملة. يتم التحقق من التوقيع، ثم تُحسب البصمة وتُقارن بالبصمة المسجلة عند التسليم من اللجنة.</p>
        <input ref={ref} id="photo" type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => void onFile(e.target.files?.[0])} />
        <label htmlFor="photo" className={`btn btn-primary w-full cursor-pointer ${busy ? "pointer-events-none opacity-50" : ""}`}><IconCamera />{busy ? "جارٍ التحليل..." : "تصوير الورقة"}</label>
        {msg && <p role="alert" className="flex gap-2 text-danger"><IconAlert />{msg}</p>}
      </section>
      {res && (
        <section role="alert" className={`card space-y-2 ${good ? "border-success/70" : "border-danger/70"}`}>
          <h2 className={`flex items-center gap-2 text-lg font-bold ${good ? "text-success" : "text-danger"}`}>{good ? <IconCheck /> : <IconAlert />}{HEAD[res.code] ?? res.code}</h2>
          {res.serial && <p>الورقة <span dir="ltr" className="font-mono">{res.serial}</span></p>}
          {res.code === "mismatch" && (
            <>
              <p>{res.diffCount} فرق مؤكد (الحد المسموح {res.k}). {res.codeVsTyped === "differs" && "كود الطالب المظلل لا يطابق المسجل."}</p>
              <ul className="max-h-40 space-y-1 overflow-auto text-sm">{res.diffs?.map((d) => <li key={d.q}>س{d.q}: عند اللجنة {L[d.base]} ، الآن {L[d.other]}</li>)}</ul>
              <p className="text-sm text-muted">تم تسجيل بلاغ عالي الخطورة وتحويل الورقة إلى "متنازع عليها". يمكنك إعادة التصوير لاستبعاد خطأ القراءة.</p>
            </>
          )}
          {res.grade && <p className="text-lg font-bold">درجة الاختيار: {res.grade.score} / {res.grade.total}{res.grade.essayCount ? ` · المقالي (${res.grade.essayCount} سؤال) للمراجعة اليدوية` : ""}</p>}
          {res.code === "match" && !res.grade && stage === "grading_receive" && <p className="text-sm text-muted">لا يوجد مفتاح إجابة للامتحان، لم تُحسب درجة.</p>}
          {(res.code === "mismatch" || res.code === "low_quality") && <button className="btn w-full" onClick={() => ref.current?.click()}>إعادة التصوير</button>}
        </section>
      )}
      {log.length > 0 && <section className="card"><h2 className="mb-2 font-bold">آخر العمليات</h2><ul className="space-y-1 text-sm">{log.map((l, i) => <li key={i} className="flex justify-between"><span dir="ltr" className="font-mono">{l.serial}</span><span>{l.code}</span></li>)}</ul></section>}
    </div>
    </AppShell>
  );
}
