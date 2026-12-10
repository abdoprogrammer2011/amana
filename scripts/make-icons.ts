// Rasterises the shield icon to PNG (192/512) without external tools. Run: npx tsx scripts/make-icons.ts
import { PNG } from "pngjs";
import { writeFileSync } from "node:fs";
function make(size: number) {
  const png = new PNG({ width: size, height: size });
  const s = size / 512;
  const inShield = (x: number, y: number) => {
    // polygon approximating the shield outline (stroke drawn as distance to polyline)
    const pts = [[256, 96], [384, 144], [384, 240], [330, 345], [256, 416], [182, 345], [128, 240], [128, 144], [256, 96]];
    let d = 1e9;
    for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, seg(x, y, pts[i], pts[i + 1]));
    const t = [[200, 262], [240, 302], [320, 214]];
    let dt = 1e9;
    for (let i = 0; i < t.length - 1; i++) dt = Math.min(dt, seg(x, y, t[i], t[i + 1]));
    return d < 14 || dt < 14;
  };
  const seg = (px: number, py: number, a: number[], b: number[]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const on = inShield(x / s, y / s);
    const i = (y * size + x) * 4;
    png.data[i] = on ? 0x34 : 0x0b; png.data[i + 1] = on ? 0xd3 : 0x16; png.data[i + 2] = on ? 0xa6 : 0x26; png.data[i + 3] = 255;
  }
  writeFileSync(`public/icons/icon-${size}.png`, PNG.sync.write(png));
}
make(192); make(512);
