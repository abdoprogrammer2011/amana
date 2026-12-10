import { NextRequest } from "next/server";
import { HttpError } from "./auth";

/** Parse multipart: field "data" (JSON string) and optional file "image" (JPEG/PNG, max 3 MB). */
export async function readUpload(req: NextRequest): Promise<{ data: unknown; image: { mime: string; data: Uint8Array } | null }> {
  const form = await req.formData().catch(() => null);
  if (!form) throw new HttpError(400, "bad_request");
  let data: unknown;
  try { data = JSON.parse(String(form.get("data"))); } catch { throw new HttpError(400, "bad_json"); }
  const f = form.get("image");
  let image: { mime: string; data: Uint8Array } | null = null;
  if (f && typeof f !== "string") {
    if (!/^image\/(jpeg|png)$/.test(f.type) || f.size > 3_000_000) throw new HttpError(400, "bad_image");
    image = { mime: f.type, data: new Uint8Array(await f.arrayBuffer()) };
  }
  return { data, image };
}
