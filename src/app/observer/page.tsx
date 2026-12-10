"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { QrScanner } from "@/components/QrScanner";
import { IconAlert, IconCamera, IconCheck, IconCloud, IconLock, IconLogout, IconQr, IconSync } from "@/components/Icons";
import { localDb, newClientId, type LocalBinding, type Outcome } from "@/lib/client/db";
import { flushQueue, requestBackgroundSync } from "@/lib/client/sync";
import { getBundledPublicKeys, verifyPayload } from "@/lib/crypto/sign";
import { processPhoto, photoErrorText } from "@/lib/client/scan";
import type { SheetLayout } from "@/config/sheet";
import { OrgNodePicker, type OrgNodeOption } from "@/components/OrgNodePicker";

type Ctx = { user: { id: string; name: string; role: string }; committee: { id: string; name: string; expected: number | null } | null; committees: { id: string; name: string; examId: string; examName: string; scopePath: string }[]; exam: { id: string; name: string } | null; publicKeys?: Record<string, string>; publicKey?: string; layouts?: SheetLayout[]; boundSerials: string[]; submittedSerials: string[]; closed: boolean };
type Alert = { kind: "ok" | "bad"; text: string } | null;
const ERR: Record<string, string> = {
  bad_signature: "توقيع غير صحيح: الورقة مزوّرة أو ليست من النظام.", malformed: "رمز QR بصيغة غير صالحة.", wrong_version: "إصدار رمز QR غير مدعوم.", bad_public_key: "مفتاح التحقق غير مضبوط.", unknown_key_id: "مفتاح توقيع QR غير موجود على هذا الجهاز.",
};
const withPublicKeys = (ctx: Ctx): Ctx => ({
  ...ctx,
  publicKeys: ctx.publicKeys ?? (ctx.publicKey ? { legacy: ctx.publicKey, k_legacy: ctx.publicKey } : getBundledPublicKeys()),
});

export default function Observer() {
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [online, setOnline] = useState(true);
  const [alert, setAlert] = useState<Alert>(null);
  const [scanning, setScanning] = useState(false);
  const [pending, setPending] = useState<string | null>(null); // verified serial awaiting student data
  const [payload, setPayload] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [manual, setManual] = useState("");
  const [queueN, setQueueN] = useState(0);
  const [bindings, setBindings] = useState<LocalBinding[]>([]);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [busy, setBusy] = useState("");
  const [present, setPresent] = useState("");
  const [closeMsg, setCloseMsg] = useState<{ ok: boolean; text: string; canForce?: boolean } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    setQueueN(await localDb.queue.count());
    setBindings(await localDb.bindings.orderBy("at").toArray());
    setOutcomes((await localDb.outcomes.orderBy("at").reverse().limit(8).toArray()));
  }, []);

  // Load committee context (cached in IndexedDB so the app starts offline).
  useEffect(() => {
    setOnline(navigator.onLine);
    const on = () => { setOnline(true); void sync(); }, off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    const msg = (e: MessageEvent) => { if (e.data?.type === "queue-flushed") void refresh(); };
    navigator.serviceWorker?.addEventListener("message", msg);
    (async () => {
      try {
        const r = await fetch("/api/observer/context");
        if (r.status === 401) { window.location.href = "/login"; return; }
        if (r.ok) { const c = withPublicKeys(await r.json() as Ctx); await localDb.meta.put({ key: "ctx", value: c }); setCtx(c); }
        else throw new Error("ctx");
      } catch {
        const c = (await localDb.meta.get("ctx"))?.value as Ctx | undefined;
        if (c) setCtx(withPublicKeys(c));
      }
      await refresh();
      void sync();
    })();
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); navigator.serviceWorker?.removeEventListener("message", msg); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function sync() {
    if (!navigator.onLine) return;
    setBusy("sync");
    try {
      const r = await flushQueue();
      if (r.sent) setAlert({ kind: "ok", text: `تمت مزامنة ${r.sent} عملية.` });
    } finally { await refresh().catch(() => {}); setBusy(""); }
  }

  /** Offline verification of a scanned/pasted payload + local duplicate check. */
  const handlePayload = useCallback(async (text: string) => {
    if (!ctx) return;
    setScanning(false);
    const v = await verifyPayload(text, ctx.publicKeys ?? getBundledPublicKeys());
    if (!v.valid) { setAlert({ kind: "bad", text: `مرفوضة: ${ERR[v.reason] ?? v.reason}` }); return; }
    const local = await localDb.bindings.get(v.serial);
    if (local || ctx.boundSerials.includes(v.serial)) { setAlert({ kind: "bad", text: `تنبيه: الورقة ${v.serial} مربوطة بطالب بالفعل. لا يمكن ربطها مرة ثانية.` }); return; }
    setPending(v.serial); setPayload(text);
    setAlert({ kind: "ok", text: `توقيع سليم. الورقة ${v.serial}. أدخل بيانات الطالب.` });
  }, [ctx]);

  async function bind(e: React.FormEvent) {
    e.preventDefault();
    if (!pending) return;
    if (!/^\d{8}$/.test(code)) { setAlert({ kind: "bad", text: "كود الطالب لازم يكون 8 أرقام." }); return; }
    const dupStudent = bindings.find((b) => b.studentCode === code);
    await localDb.queue.add({ clientId: newClientId(), kind: "bind", createdAt: Date.now(), payload, studentCode: code, studentName: name.trim(), scannedAt: new Date().toISOString() });
    await localDb.bindings.put({ serial: pending, studentCode: code, submitted: false, at: Date.now() });
    setAlert({ kind: dupStudent ? "bad" : "ok", text: dupStudent ? `تم الحفظ، لكن كود الطالب ${code} مستخدم في ورقة أخرى. سيظهر تنبيه للإدارة.` : `تم ربط الورقة ${pending} بالطالب. ${navigator.onLine ? "" : "محفوظة على الجهاز وستُرسل عند عودة الاتصال."}` });
    setPending(null); setPayload(""); setCode(""); setName("");
    await refresh(); void requestBackgroundSync(); void sync();
  }

  async function capture(file: File | undefined) {
    if (!file || !ctx) return;
    setBusy("capture"); setAlert(null);
    const r = await processPhoto(file, ctx.publicKeys ?? getBundledPublicKeys(), ctx.layouts ?? []);
    setBusy("");
    if (!r.ok) { setAlert({ kind: "bad", text: photoErrorText[r.reason] + (r.detail && r.reason === "forged" ? ` (${ERR[r.detail] ?? r.detail})` : "") }); return; }
    const b = await localDb.bindings.get(r.serial);
    if (!b) { setAlert({ kind: "bad", text: `الورقة ${r.serial} غير مربوطة بطالب على هذا الجهاز. اربطها أولاً.` }); return; }
    if (b.submitted) { setAlert({ kind: "bad", text: `الورقة ${r.serial} تم تسليمها بالفعل.` }); return; }
    const fp = r.scan.fingerprint;
    if (fp.quality === "low") { setAlert({ kind: "bad", text: `جودة القراءة ضعيفة (${fp.ambiguous} سؤال غير واضح). أعد التصوير بإضاءة أفضل.` }); return; }
    if (/\d{8}/.test(fp.code) && fp.code !== b.studentCode) setAlert({ kind: "bad", text: `تنبيه: الكود المظلل في الورقة (${fp.code}) يختلف عن المدخل (${b.studentCode}). تم الحفظ وسيُبلَّغ عنه.` });
    else setAlert({ kind: "ok", text: `تم تصوير الورقة ${r.serial} وحفظ بصمتها (ثقة ${Math.round(fp.confidence * 100)}%).` });
    await localDb.queue.add({ clientId: newClientId(), kind: "submit", createdAt: Date.now(), payload: r.payload, fingerprint: fp, image: r.evidence });
    await refresh(); void requestBackgroundSync(); void sync();
    if (fileRef.current) fileRef.current.value = "";
  }

  async function close(force = false) {
    const n = Number(present);
    if (!Number.isInteger(n) || n < 0) { setCloseMsg({ ok: false, text: "أدخل عدد الطلاب الحاضرين." }); return; }
    if (queueN > 0) { setCloseMsg({ ok: false, text: "في عمليات لم تُرسل بعد. اتصل بالإنترنت وزامن أولاً." }); return; }
    setBusy("close");
    try {
      const r = await fetch("/api/observer/close", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ presentCount: n, force }) });
      const j = await r.json();
      if (j.ok) { setCloseMsg({ ok: true, text: `تم إغلاق اللجنة: حاضر ${j.present}، مربوط ${j.bound}، مُسلَّم ${j.submitted}.` }); setCtx({ ...ctx!, closed: true }); }
      else if (j.code === "count_mismatch") setCloseMsg({ ok: false, canForce: j.canForce, text: `الأعداد غير متطابقة: حاضر ${j.present}، مربوط ${j.bound}، مُسلَّم ${j.submitted}. تم تسجيل بلاغ للإدارة.` });
      else setCloseMsg({ ok: false, text: j.code === "already_closed" ? "اللجنة مغلقة بالفعل." : "تعذر الإغلاق." });
    } catch { setCloseMsg({ ok: false, text: "الإغلاق يحتاج اتصالاً بالإنترنت." }); }
    setBusy("");
  }

  async function logout() { await fetch("/api/auth/logout", { method: "POST" }); window.location.href = "/login"; }

  if (!ctx) return <main className="p-6 text-muted">جارٍ التحميل...</main>;
  async function selectCommittee(committeeId: string) {
    setBusy("committee");
    setAlert(null);
    try {
      const response = await fetch("/api/auth/select-committee", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ committeeId }),
      });
      if (!response.ok) {
        setAlert({ kind: "bad", text: "هذا الحساب غير مكلّف باللجنة المختارة." });
        return;
      }
      await localDb.meta.delete("ctx");
      window.location.reload();
    } catch {
      setAlert({ kind: "bad", text: "تعذر الاتصال لتغيير اللجنة النشطة." });
    } finally {
      setBusy("");
    }
  }
  const committeeOptions: OrgNodeOption[] = ctx.committees.map((committee) => ({
    id: committee.id,
    name: committee.name,
    node_type: "committee",
    parent_id: null,
    path: `${committee.scopePath ?? ""} / اللجنة · ${committee.name} / ${committee.examName}`,
  }));
  if (!ctx.committee || !ctx.exam) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-4" dir="rtl">
        <header className="flex items-start justify-between gap-3">
          <div><h1 className="text-xl font-bold">اختيار اللجنة النشطة</h1><p className="mt-1 text-sm text-muted">{ctx.user.name} · لديك أكثر من لجنة مكلّف بها.</p></div>
          <button className="btn" onClick={logout} aria-label="تسجيل الخروج"><IconLogout /></button>
        </header>
        {alert && <p role="alert" className="text-danger">{alert.text}</p>}
        <section className="card space-y-3">
          <label className="label">اللجنة والامتحان</label>
          <OrgNodePicker label="اختيار اللجنة النشطة" nodes={committeeOptions} options={committeeOptions} value="" onChange={(committeeId) => void selectCommittee(committeeId)} disabled={busy === "committee"} placeholder="ابحث باسم اللجنة أو مقرها" />
        </section>
      </main>
    );
  }
  const unsubmitted = bindings.filter((b) => !b.submitted);
  return (
    <main className="mx-auto max-w-md space-y-4 p-4 pb-24">
      <header className="flex items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold">{ctx.committee.name}</h1>
          <p className="text-sm text-muted">{ctx.exam.name}</p>
          {ctx.committees.length > 1 && <div className="mt-2">
            <label className="label">اللجنة النشطة</label>
            <OrgNodePicker
              label="تغيير اللجنة النشطة"
              nodes={committeeOptions}
              options={committeeOptions}
              value={ctx.committee.id}
              onChange={(committeeId) => void selectCommittee(committeeId)}
              disabled={busy === "committee"}
              placeholder="ابحث باسم اللجنة أو مقرها"
            />
          </div>}
        </div>
        <button className="btn" onClick={logout} aria-label="تسجيل الخروج"><IconLogout /></button>
      </header>

      <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm" role="status">
        <span className={`flex items-center gap-2 ${online ? "text-success" : "text-warn"}`}><IconCloud off={!online} />{online ? "متصل" : "بدون اتصال"}</span>
        <span className="text-muted">في الانتظار: {queueN}</span>
        <button className="btn !min-h-11 !px-3" onClick={sync} disabled={!online || busy === "sync"} aria-label="مزامنة الآن"><IconSync /></button>
      </div>

      {alert && (
        <div role="alert" className={`flex items-start gap-3 rounded-xl border p-3 ${alert.kind === "ok" ? "border-success/60 text-success" : "border-danger/70 text-danger"}`}>
          {alert.kind === "ok" ? <IconCheck /> : <IconAlert />}<p className="flex-1 text-text">{alert.text}</p>
        </div>
      )}

      <section className="card space-y-3" aria-labelledby="bind-h">
        <h2 id="bind-h" className="flex items-center gap-2 text-lg font-bold"><IconQr />1. ربط ورقة بطالب</h2>
        {scanning ? <QrScanner onResult={handlePayload} onClose={() => setScanning(false)} /> : <button className="btn btn-primary w-full" onClick={() => setScanning(true)} disabled={ctx.closed}><IconCamera />مسح رمز QR</button>}
        <details className="text-sm text-muted">
          <summary className="min-h-11 cursor-pointer py-2">إدخال الرمز يدوياً</summary>
          <label className="label" htmlFor="manual">محتوى الرمز</label>
          <input id="manual" dir="ltr" className="field font-mono text-xs" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="v1.100001.…" />
          <button className="btn mt-2 w-full" onClick={() => void handlePayload(manual.trim())}>تحقق</button>
        </details>
        {pending && (
          <form onSubmit={bind} className="space-y-3 border-t border-border pt-3">
            <p className="font-semibold">الورقة <span dir="ltr" className="font-mono">{pending}</span></p>
            <div><label className="label" htmlFor="code">كود الطالب (8 أرقام)</label><input id="code" dir="ltr" inputMode="numeric" pattern="\d{8}" maxLength={8} className="field" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required /></div>
            <div><label className="label" htmlFor="name">اسم الطالب</label><input id="name" className="field" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} /></div>
            <p className="flex items-center gap-2 text-xs text-muted"><IconLock />الاسم يُشفَّر على الجهاز عند الإرسال ويُحذف تلقائياً بعد اعتماد الامتحان.</p>
            <div className="flex gap-2"><button className="btn btn-primary flex-1">ربط</button><button type="button" className="btn" onClick={() => setPending(null)}>إلغاء</button></div>
          </form>
        )}
      </section>

      <section className="card space-y-3" aria-labelledby="cap-h">
        <h2 id="cap-h" className="flex items-center gap-2 text-lg font-bold"><IconCamera />2. تصوير الورقة المعبّأة</h2>
        <p className="text-sm text-muted">صوّر الورقة كاملة (العلامات السوداء الأربع ظاهرة). بصمة الإجابات تُحسب على الجهاز ولو بدون إنترنت.</p>
        <input ref={fileRef} id="photo" type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => void capture(e.target.files?.[0])} />
        <label htmlFor="photo" className={`btn btn-primary w-full cursor-pointer ${ctx.closed || busy === "capture" ? "pointer-events-none opacity-50" : ""}`}><IconCamera />{busy === "capture" ? "جارٍ التحليل..." : "تصوير الورقة"}</label>
        {unsubmitted.length > 0 && <p className="text-sm text-muted">مربوطة وبانتظار التصوير: <span dir="ltr" className="font-mono">{unsubmitted.map((b) => b.serial).join(", ")}</span></p>}
      </section>

      <section className="card space-y-3" aria-labelledby="close-h">
        <h2 id="close-h" className="text-lg font-bold">3. إغلاق اللجنة</h2>
        <p className="text-sm text-muted">مربوط على هذا الجهاز: {bindings.length} · مُسلَّم: {bindings.filter((b) => b.submitted).length}</p>
        <div><label className="label" htmlFor="present">عدد الطلاب الحاضرين</label><input id="present" dir="ltr" inputMode="numeric" className="field" value={present} onChange={(e) => setPresent(e.target.value.replace(/\D/g, ""))} disabled={ctx.closed} /></div>
        <button className="btn btn-danger w-full" onClick={() => void close(false)} disabled={ctx.closed || busy === "close"}>{ctx.closed ? "اللجنة مغلقة" : "إغلاق اللجنة"}</button>
        {closeMsg && <p role="alert" className={closeMsg.ok ? "text-success" : "text-danger"}>{closeMsg.text}</p>}
        {closeMsg?.canForce && <button className="btn w-full" onClick={() => void close(true)}>إغلاق رغم الفرق (رئيس اللجنة)</button>}
      </section>

      {outcomes.length > 0 && (
        <section className="card" aria-labelledby="out-h">
          <h2 id="out-h" className="mb-2 text-lg font-bold">آخر نتائج المزامنة</h2>
          <ul className="space-y-2 text-sm">
            {outcomes.map((o) => (
              <li key={o.clientId} className={`flex justify-between gap-2 ${o.ok ? "text-success" : "text-danger"}`}>
                <span dir="ltr" className="font-mono">{o.serial}</span><span>{o.kind === "bind" ? "ربط" : "تسليم"}: {o.code}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
