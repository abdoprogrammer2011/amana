"use client";
import { useEffect, useRef, useState } from "react";
import { loadOpenCv, fileToRgba } from "@/lib/client/cvloader";
import { scanSheet } from "@/lib/vision/cv";
import { SHEET } from "@/config/sheet";
import type { BubbleRead, Fingerprint } from "@/lib/vision/types";

const SAMPLES = ["sample-100001-a.png", "sample-100001-b.png", "sample-100002-a.png", "sample-100003-pencil-dim.png", "sample-SWAPPED-qr100002-paper100001.png"];
const COLORS = { marked: "#34D3A6", ambiguous: "#F5C451", unmarked: "rgba(169,186,205,0.35)" };

export default function Calibration() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [fp, setFp] = useState<Fingerprint | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const last = useRef<{ bubbles: BubbleRead[]; warped: { data: Uint8Array | Uint8ClampedArray; width: number; height: number; pxPerMm: number } } | null>(null);

  function draw() {
    const l = last.current, c = canvas.current;
    if (!l || !c) return;
    const { warped, bubbles } = l;
    c.width = warped.width; c.height = warped.height;
    const ctx = c.getContext("2d")!;
    const img = ctx.createImageData(warped.width, warped.height);
    for (let i = 0; i < warped.data.length; i++) { const v = warped.data[i]; img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
    ctx.putImageData(img, 0, 0);
    const s = warped.pxPerMm;
    for (const b of bubbles) {
      if (!showAll && b.state === "unmarked") continue;
      ctx.beginPath(); ctx.arc(b.x * s, b.y * s, b.r * s, 0, Math.PI * 2);
      ctx.lineWidth = 3; ctx.strokeStyle = COLORS[b.state]; ctx.stroke();
    }
  }
  useEffect(draw, [showAll, fp]);

  async function run(blob: Blob) {
    setBusy(true); setErr(""); setFp(null);
    try {
      const [cv, img] = await Promise.all([loadOpenCv(), fileToRgba(blob)]);
      const r = scanSheet(cv, img);
      if (!r.ok) { setErr(r.reason === "no_marks" ? "لم أجد علامات الأركان." : "هندسة الورقة غير سليمة."); return; }
      last.current = { bubbles: r.bubbles, warped: r.warped };
      setQr(r.qrPayload); setFp(r.fingerprint);
    } catch (e) { setErr(String(e)); } finally { setBusy(false); }
  }
  async function sample(name: string) { run(await (await fetch(`/samples/${name}`)).blob()); }

  return (
    <main className="mx-auto max-w-5xl space-y-4 p-4">
      <h1 className="text-xl font-bold">معايرة قارئ الفقاعات</h1>
      <p className="text-muted">ارفع صورة ورقة مطبوعة أو جرّب عيّنة محاكاة. الدوائر الخضراء مظللة، الصفراء غير واضحة. إن لم تنطبق الدوائر على الفقاعات المطبوعة عدّل الأرقام في <span dir="ltr" className="font-mono">src/config/sheet.ts</span>.</p>
      <div className="card flex flex-wrap gap-2">
        <input id="f" type="file" accept="image/*" className="sr-only" onChange={(e) => e.target.files?.[0] && run(e.target.files[0])} />
        <label htmlFor="f" className="btn btn-primary cursor-pointer">رفع صورة</label>
        {SAMPLES.map((n) => <button key={n} className="btn text-sm" onClick={() => sample(n)} dir="ltr">{n.replace("sample-", "").replace(".png", "")}</button>)}
      </div>
      {busy && <p className="text-muted">جارٍ التحليل...</p>}
      {err && <p role="alert" className="text-danger">{err}</p>}
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <canvas ref={canvas} className="w-full rounded-xl border border-border bg-black" aria-label="الورقة بعد التصحيح مع الفقاعات المكتشفة" />
        {fp && (
          <aside className="card space-y-2 text-sm">
            <p>الجودة: <b className={fp.quality === "ok" ? "text-success" : "text-danger"}>{fp.quality === "ok" ? "جيدة" : "ضعيفة"}</b> {fp.reasons.join(", ")}</p>
            <p>الثقة: {Math.round(fp.confidence * 100)}% · غير واضح: {fp.ambiguous} · المحاذاة: {Math.round(fp.registration * 100)}%</p>
            <p>العتبة: {fp.thresholds.marked} ({fp.thresholds.adaptive ? "تكيفية" : "افتراضية"}) · الحد الأدنى للغموض: {fp.thresholds.ambiguousBelow}</p>
            <p>كود الطالب المقروء: <span dir="ltr" className="font-mono">{fp.code}</span></p>
            <p>الأسئلة ({SHEET.questions}):</p>
            <p dir="ltr" className="break-all font-mono text-xs">{fp.answers}</p>
            <p>QR: <span dir="ltr" className="break-all font-mono text-xs">{qr ?? "لم يُقرأ"}</span></p>
            <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="h-5 w-5" />إظهار كل الفقاعات</label>
          </aside>
        )}
      </div>
    </main>
  );
}
