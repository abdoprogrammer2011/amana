"use client";
import { useState } from "react";
import { IconShield } from "@/components/Icons";

const HOME: Record<string, string> = { observer: "/observer", committee_head: "/observer", control: "/control/answer-key", grader: "/receive/grading_receive", admin: "/dashboard", super_admin: "/platform", governorate_admin: "/dashboard", directorate_admin: "/dashboard", venue_admin: "/dashboard" };

export default function Login() {
  const [u, setU] = useState("");
  const [p, setP] = useState("");
  const [code, setCode] = useState("");
  const [totpRequired, setTotpRequired] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: u, password: p, code: totpRequired ? code : undefined }) });
      if (r.status === 429) return setErr("محاولات كثيرة. انتظر عدة دقائق.");
      if (r.status === 503) {
        const result = await r.json().catch(() => ({})) as { message?: string };
        return setErr(result.message ?? "تعذر الاتصال بخدمة تسجيل الدخول. أعد المحاولة لاحقًا.");
      }
      if (r.status === 401) {
        const result = await r.json().catch(() => ({ totpRequired: false })) as { totpRequired?: boolean };
        if (result.totpRequired) {
          setTotpRequired(true);
          setErr("أدخل رمز المصادقة الثنائية من تطبيق المصادقة.");
          return;
        }
      }
      if (!r.ok) return setErr("اسم المستخدم أو كلمة المرور غير صحيحة.");
      const me = await (await fetch("/api/auth/me")).json();
      if (me.user.must_change_password) { window.location.href = "/change-password"; return; }
      window.location.href = HOME[me.user.role] ?? "/observer";
    } catch { setErr("تعذر الوصول إلى خادم المنصة. تحقّق من الاتصال ثم أعد المحاولة."); } finally { setBusy(false); }
  }
  return (
    <main className="login-page" dir="rtl">
      <section className="login-panel" aria-labelledby="login-title">
        <div className="login-brand">
          <div className="login-mark"><IconShield /></div>
          <div>
            <p>منصة الامتحانات</p>
            <h1 id="login-title">أمانة</h1>
          </div>
        </div>
        <div className="login-intro">
          <h2>تسجيل الدخول</h2>
          <p>أدخل بيانات حسابك لمتابعة أعمال الامتحان.</p>
        </div>
        <form onSubmit={submit} className="login-form">
          <div>
            <label className="label" htmlFor="u">اسم المستخدم</label>
            <input id="u" className="field" autoComplete="username" value={u} onChange={(e) => setU(e.target.value)} required />
          </div>
          <div>
            <label className="label" htmlFor="p">كلمة المرور</label>
            <input id="p" type="password" className="field" autoComplete="current-password" value={p} onChange={(e) => setP(e.target.value)} required />
          </div>
          {totpRequired && (
            <div>
              <label className="label" htmlFor="totp">رمز المصادقة الثنائية</label>
              <input id="totp" className="field text-center font-mono tracking-[0.35em]" inputMode="numeric" autoComplete="one-time-code" maxLength={20} value={code} onChange={(e) => setCode(e.target.value.replace(/\s/g, "").slice(0, 20))} required />
            </div>
          )}
          {err && <p role="alert" aria-live="polite" className="login-error">{err}</p>}
          <button className="btn btn-primary login-submit w-full" disabled={busy}>
            {busy && <span className="login-spinner" aria-hidden="true" />}
            {busy ? "جارٍ التحقق..." : "دخول إلى المنصة"}
          </button>
        </form>
      </section>
    </main>
  );
}
