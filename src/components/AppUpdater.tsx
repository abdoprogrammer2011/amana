"use client";

import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { downloadAndInstallApk, getLatestRelease, isNewerVersion, type AppRelease } from "@/lib/mobile-updates";

type UpdateStatus = "downloading" | "installing" | "failed";

export function AppUpdater() {
  const [release, setRelease] = useState<AppRelease | null>(null);
  const [currentVersion, setCurrentVersion] = useState("");
  const [status, setStatus] = useState<UpdateStatus>("downloading");
  const [error, setError] = useState("");
  const attemptedTag = useRef("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const startInstall = useCallback(async (target: AppRelease) => {
    const apk = target.assets.find((asset) => asset.name.toLowerCase().endsWith(".apk"));
    if (!apk) {
      setStatus("failed");
      setError("لا يتضمن هذا الإصدار ملف تثبيت APK. افتح صفحة الإصدار أو تواصل مع المسؤول.");
      return;
    }

    setError("");
    setStatus("downloading");
    try {
      await downloadAndInstallApk(apk);
      setStatus("installing");
    } catch (cause) {
      const code = cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
        ? cause.code
        : cause instanceof Error ? cause.message : "";
      setError(code === "INSTALL_PERMISSION_REQUIRED"
        ? "اسمح لأمانة بتثبيت التطبيقات من إعدادات Android، ثم أعد المحاولة."
        : code === "invalid_release_asset"
          ? "ملف التحديث غير صالح. افتح صفحة الإصدار أو تواصل مع المسؤول."
          : "تعذر تنزيل التحديث أو فتح مُثبّت Android. تحقق من اتصالك ثم أعد المحاولة.");
      setStatus("failed");
      console.error("Unable to install mandatory mobile update", cause);
    }
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let mounted = true;
    void (async () => {
      try {
        const info = await App.getInfo();
        if (!mounted) return;
        setCurrentVersion(info.version);

        const latest = await getLatestRelease();
        if (!mounted || !isNewerVersion(latest.tag_name, info.version)) return;

        setRelease(latest);
        if (attemptedTag.current !== latest.tag_name) {
          attemptedTag.current = latest.tag_name;
          void startInstall(latest);
        } else {
          setStatus("downloading");
        }
      } catch (cause) {
        console.error("Unable to check for mobile updates", cause);
      }
    })();

    return () => { mounted = false; };
  }, [startInstall]);

  useEffect(() => {
    if (release) headingRef.current?.focus();
  }, [release]);

  function keepFocusInDialog(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      return;
    }
    if (event.key !== "Tab") return;

    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]");
    if (!focusable?.length) {
      event.preventDefault();
      headingRef.current?.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === headingRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === headingRef.current)) {
      event.preventDefault();
      first.focus();
    }
  }

  if (!release) return null;

  const apkAvailable = release.assets.some((asset) => asset.name.toLowerCase().endsWith(".apk"));

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center overflow-y-auto bg-slate-950/80 p-4" dir="rtl">
      <section
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="mandatory-update-title"
        aria-describedby="mandatory-update-description"
        onKeyDown={keepFocusInDialog}
        className="my-auto w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
      >
        <p className="text-sm text-muted">تحديث تطبيق أمانة</p>
        <h2
          ref={headingRef}
          id="mandatory-update-title"
          tabIndex={-1}
          className="mt-2 text-2xl font-bold text-[#142033] focus:outline-none"
        >
          يلزم تثبيت التحديث
        </h2>
        <p id="mandatory-update-description" className="mt-3 text-sm leading-6 text-muted">
          لن تتمكن من متابعة استخدام التطبيق قبل تثبيت الإصدار {release.tag_name}.
          الإصدار المثبت حاليًا {currentVersion}.
        </p>
        {release.body && <p className="mt-3 max-h-24 overflow-auto text-sm leading-6 text-[#344054]">{release.body}</p>}
        <p role={status === "failed" ? "alert" : "status"} aria-live="polite" className="mt-4 text-sm leading-6 text-[#344054]">
          {status === "downloading" && "جارٍ تنزيل التحديث. أبقِ التطبيق مفتوحًا."}
          {status === "installing" && "تم فتح مُثبّت Android. أكمل التثبيت للمتابعة."}
          {status === "failed" && error}
        </p>
        {apkAvailable ? (
          <button
            type="button"
            className="btn btn-primary mt-5 min-h-12 w-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            onClick={() => void startInstall(release)}
            disabled={status === "downloading"}
          >
            {status === "downloading" ? "جارٍ تنزيل التحديث…" : status === "installing" ? "إعادة فتح المُثبّت" : "إعادة المحاولة"}
          </button>
        ) : (
          <a
            className="btn btn-primary mt-5 flex min-h-12 w-full items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            href={release.html_url}
            target="_blank"
            rel="noreferrer"
          >
            فتح صفحة الإصدار
          </a>
        )}
      </section>
    </div>
  );
}
