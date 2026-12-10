"use client";
import { useState } from "react";

const HOME: Record<string, string> = {
  observer: "/observer",
  committee_head: "/observer",
  control: "/control/answer-key",
  grader: "/receive/grading_receive",
  admin: "/dashboard",
  super_admin: "/dashboard",
};

export default function ChangePassword() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (newPassword !== confirmation) {
      setError("كلمتا المرور غير متطابقتين.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error === "invalid_current_password"
          ? "كلمة المرور المؤقتة غير صحيحة."
          : result.error === "password_unchanged"
            ? "اختر كلمة مرور جديدة مختلفة."
            : "كلمة المرور الجديدة يجب ألا تقل عن 12 حرفًا.");
        return;
      }
      const me = await (await fetch("/api/auth/me")).json();
      window.location.replace(HOME[me.user.role] ?? "/login");
    } catch {
      setError("تعذر الاتصال بالخادم لتغيير كلمة المرور.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 p-5" dir="rtl">
      <header>
        <h1 className="text-2xl font-bold">تغيير كلمة المرور</h1>
        <p className="mt-2 text-sm text-muted">يجب تغيير كلمة المرور المؤقتة قبل استخدام الحساب.</p>
      </header>
      <form onSubmit={(event) => void submit(event)} className="card space-y-4">
        <div>
          <label className="label" htmlFor="current-password">كلمة المرور المؤقتة</label>
          <input id="current-password" className="field" type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required />
        </div>
        <div>
          <label className="label" htmlFor="new-password">كلمة المرور الجديدة</label>
          <input id="new-password" className="field" type="password" autoComplete="new-password" minLength={12} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required />
          <p className="mt-1 text-xs text-muted">12 حرفًا على الأقل.</p>
        </div>
        <div>
          <label className="label" htmlFor="confirm-password">تأكيد كلمة المرور</label>
          <input id="confirm-password" className="field" type="password" autoComplete="new-password" minLength={12} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required />
        </div>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <button className="btn btn-primary w-full" disabled={busy}>{busy ? "جارٍ الحفظ..." : "حفظ كلمة المرور"}</button>
      </form>
    </main>
  );
}
