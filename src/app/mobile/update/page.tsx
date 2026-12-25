"use client";

import { App } from "@capacitor/app";
import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { downloadAndInstallApk, getLatestRelease, isNewerVersion, type AppRelease } from "@/lib/mobile-updates";

export default function MobileUpdatePage() {
  const [currentVersion, setCurrentVersion] = useState("جارٍ التحقق");
  const [release, setRelease] = useState<AppRelease | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const info = await App.getInfo();
        if (mounted) setCurrentVersion(info.version);
      } catch {
        if (mounted) setCurrentVersion("إصدار الويب");
      }

      try {
        const latest = await getLatestRelease();
        if (!mounted) return;
        setRelease(latest);
      } catch {
        if (mounted) setError("تعذر الاتصال بسجل الإصدارات. يمكن المحاولة بعد العودة للاتصال.");
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, []);

  const apk = release?.assets.find((asset) => asset.name.toLowerCase().endsWith(".apk"));
  const updateAvailable = release?.tag_name
    ? currentVersion !== "إصدار الويب" && isNewerVersion(release.tag_name, currentVersion)
    : false;
  const appIsUpToDate = Boolean(
    release && Capacitor.isNativePlatform() && currentVersion !== "إصدار الويب" && !updateAvailable,
  );
  const canOfferDownload = Boolean(apk && (!Capacitor.isNativePlatform() || updateAvailable));

  async function installUpdate() {
    if (!apk) return;
    setDownloading(true);
    setError("");
    try {
      await downloadAndInstallApk(apk);
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : "";
      setError(code === "invalid_release_asset"
        ? "ملف التحديث غير صالح"
        : code === "INSTALL_PERMISSION_REQUIRED"
          ? "اسمح لأمانة بتثبيت التطبيقات من إعدادات Android، ثم اضغط التثبيت مرة أخرى"
        : "تعذر تنزيل التحديث أو فتح مُثبّت Android");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-lg items-center px-5 py-10" dir="rtl">
      <section className="w-full rounded-[28px] border border-slate-200/80 bg-white p-6 shadow-xl">
        <p className="text-sm text-[#5B6475]">تحديث تطبيق أمانة</p>
        <h1 className="mt-2 text-3xl font-bold text-[#142033]">
          {loading
            ? "جارٍ التحقق"
            : updateAvailable
              ? "يتوفر إصدار جديد"
              : appIsUpToDate
                ? "التطبيق محدّث"
                : Capacitor.isNativePlatform()
                  ? "تعذر التحقق من إصدار التطبيق"
                  : "التحديثات متاحة داخل تطبيق أمانة"}
        </h1>
        <div className="mt-5 rounded-2xl bg-[#F4F7FC] p-4">
          <p className="text-sm text-[#5B6475]">الإصدار المثبت</p>
          <p className="mt-1 text-lg font-bold text-[#142033]" dir="ltr">{currentVersion}</p>
          {release && (
            <>
              <p className="mt-4 text-sm text-[#5B6475]">أحدث إصدار</p>
              <p className="mt-1 text-lg font-bold text-[#142033]" dir="ltr">{release.tag_name}</p>
            </>
          )}
        </div>
        {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
        {release?.body && <p className="mt-4 max-h-32 overflow-auto text-sm leading-6 text-[#344054]">{release.body}</p>}
        <div className="mt-6 flex gap-3">
          {canOfferDownload && apk && Capacitor.isNativePlatform() ? (
            <button type="button" className="btn btn-primary flex-1" onClick={() => void installUpdate()} disabled={downloading}>
              {downloading ? "جارٍ تنزيل التحديث…" : "تنزيل التحديث وتثبيته"}
            </button>
          ) : canOfferDownload && apk ? (
            <a className="btn btn-primary flex-1 text-center" href={apk.browser_download_url} target="_blank" rel="noreferrer">
              تنزيل التحديث
            </a>
          ) : canOfferDownload && release ? (
            <a className="btn btn-primary flex-1 text-center" href={release.html_url} target="_system" rel="noreferrer">
              فتح صفحة الإصدار
            </a>
          ) : null}
          <button type="button" className="btn flex-1" onClick={() => window.history.length > 1 ? window.history.back() : window.location.assign("/")}>
            العودة للتطبيق
          </button>
        </div>
      </section>
    </main>
  );
}
