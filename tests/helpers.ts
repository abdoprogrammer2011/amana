import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let cvP: Promise<any> | null = null;
/** Loads the same opencv.js used in the browser, under Node. */
export function loadCv(): Promise<any> {
  if (!cvP) cvP = (async () => {
    let cv = require("@techstark/opencv-js");
    if (cv instanceof Promise) cv = await cv;
    else if (!cv.Mat) await new Promise<void>((r) => { cv.onRuntimeInitialized = () => r(); });
    return cv;
  })();
  return cvP;
}
