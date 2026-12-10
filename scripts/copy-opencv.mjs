// Copies OpenCV.js to public/vendor so the browser loads it as a static (cacheable, offline-capable) asset.
import { copyFileSync, mkdirSync, existsSync } from "node:fs";
const src = "node_modules/@techstark/opencv-js/dist/opencv.js";
if (existsSync(src)) {
  mkdirSync("public/vendor", { recursive: true });
  copyFileSync(src, "public/vendor/opencv.js");
  console.log("opencv.js copied to public/vendor");
}
