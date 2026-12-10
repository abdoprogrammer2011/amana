"use client";
import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";

/** Live camera QR scanner: native BarcodeDetector when present, jsQR on canvas frames otherwise. */
export function QrScanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [engine, setEngine] = useState("");

  useEffect(() => {
    let stop = false;
    let stream: MediaStream | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } }, audio: false });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const BD = (window as unknown as { BarcodeDetector?: new (o: object) => { detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]> } }).BarcodeDetector;
        const det = BD ? new BD({ formats: ["qr_code"] }) : null;
        setEngine(det ? "BarcodeDetector" : "jsQR");
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const tick = async () => {
          if (stop || !video.current) return;
          const v = video.current;
          if (v.readyState >= 2 && v.videoWidth) {
            try {
              if (det) {
                const r = await det.detect(v);
                if (r[0]) { onResult(r[0].rawValue); return; }
              } else {
                canvas.width = v.videoWidth; canvas.height = v.videoHeight;
                ctx.drawImage(v, 0, 0);
                const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
                if (code) { onResult(code.data); return; }
              }
            } catch { /* keep scanning */ }
          }
          setTimeout(tick, det ? 120 : 200);
        };
        tick();
      } catch {
        setErr("تعذر تشغيل الكاميرا. اسمح بالوصول للكاميرا أو استخدم اللصق اليدوي.");
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [onResult]);

  return (
    <div className="card space-y-3" role="dialog" aria-label="مسح رمز QR">
      <div className="relative aspect-square overflow-hidden rounded-xl bg-black">
        <video ref={video} className="h-full w-full object-cover" playsInline muted />
        <div className="pointer-events-none absolute inset-8 rounded-xl border-2 border-success/80" />
      </div>
      {err ? <p className="text-danger" role="alert">{err}</p> : <p className="text-sm text-muted">وجّه الكاميرا نحو رمز QR أعلى يمين الورقة. {engine && `(${engine})`}</p>}
      <button className="btn w-full" onClick={onClose}>إغلاق الكاميرا</button>
    </div>
  );
}
