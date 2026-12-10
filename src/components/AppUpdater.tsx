"use client";

import { App } from "@capacitor/app";
import { useEffect, useState } from "react";
import Link from "next/link";
import { getLatestRelease, isNewerVersion, type AppRelease } from "@/lib/mobile-updates";

export function AppUpdater() {
  const [open, setOpen] = useState(false);
  const [release, setRelease] = useState<AppRelease | null>(null);
  const [currentVersion, setCurrentVersion] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    (async () => {
      let nativeVersion = "";
      try {
        nativeVersion = (await App.getInfo()).version;
      } catch {
        setLoading(false);
        return;
      }
      if (!mounted) return;
      setCurrentVersion(nativeVersion);

      try {
        const latest = await getLatestRelease();
        if (mounted && isNewerVersion(latest.tag_name, nativeVersion)) {
          setRelease(latest);
          setOpen(true);
        }
      } catch {}

      if (!mounted) return;
      setLoading(false);
    })();
    return () => { mounted = false; };
  }, []);

  if (loading || !open || !release) return null;

  return (
    <section role="status" aria-live="polite" className="fixed bottom-4 left-4 right-4 z-[100] m-0 max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:left-auto sm:right-6 sm:w-[22rem]" dir="rtl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-xs text-muted">تحديث التطبيق</p>
          <h2 className="mt-1 text-lg font-bold text-[#142033]">يتوفر إصدار جديد</h2>
        </div>
        <button type="button" className="btn min-h-12 px-3" onClick={() => setOpen(false)} aria-label="إغلاق إشعار التحديث">لاحقًا</button>
      </div>
      <p className="mt-3 text-sm text-muted">
        الإصدار المثبت {currentVersion} · أحدث إصدار {release.tag_name}
      </p>
      {release.body && <p className="mt-3 max-h-24 overflow-auto text-sm leading-6 text-[#344054]">{release.body}</p>}
      <div className="mt-4 flex gap-2">
        <Link className="btn btn-primary min-h-12 flex-1 text-center" href="/mobile/update">عرض التحديث</Link>
      </div>
    </section>
  );
}
