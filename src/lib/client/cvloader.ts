"use client";
import type { CV, RGBAImage } from "@/lib/vision/cv";

let cvPromise: Promise<CV> | null = null;
/** Loads /vendor/opencv.js (copied from node_modules by `npm install`), cached by the service worker. */
export function loadOpenCv(): Promise<CV> {
  if (!cvPromise) {
    cvPromise = new Promise<CV>((resolve, reject) => {
      const w = window as unknown as { cv?: any };
      const ready = async () => {
        let cv = w.cv;
        if (cv && typeof cv.then === "function") cv = await cv;
        if (cv && cv.Mat) return resolve(cv);
        cv.onRuntimeInitialized = () => resolve(cv);
      };
      if (w.cv) { void ready(); return; }
      const s = document.createElement("script");
      s.src = "/vendor/opencv.js";
      s.async = true;
      s.onload = () => void ready();
      s.onerror = () => { cvPromise = null; reject(new Error("opencv_load_failed")); };
      document.head.appendChild(s);
    });
  }
  return cvPromise;
}

/** Decode a File/Blob to RGBA, scaling so the long side is at most `maxSide` px. */
export async function fileToRgba(file: Blob, maxSide = 2200): Promise<RGBAImage> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

/** Warped gray -> JPEG evidence image. */
export async function grayToJpeg(g: { data: Uint8Array | Uint8ClampedArray; width: number; height: number }, quality = 0.8): Promise<Blob> {
  const c = document.createElement("canvas");
  c.width = g.width; c.height = g.height;
  const img = new ImageData(g.width, g.height);
  for (let i = 0; i < g.data.length; i++) { const v = g.data[i]; img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
  c.getContext("2d")!.putImageData(img, 0, 0);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("jpeg"))), "image/jpeg", quality));
}
