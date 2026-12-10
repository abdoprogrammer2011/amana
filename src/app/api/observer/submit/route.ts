import { NextRequest } from "next/server";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { SubmitSchema, submitSheet } from "@/server/domain";
import { readUpload } from "@/server/upload";

export const POST = route(async (req: NextRequest) => {
  const u = await requireRole(req, ["observer", "committee_head"]);
  const { data, image } = await readUpload(req);
  const body = SubmitSchema.safeParse(data);
  if (!body.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const r = await db.tx((q) => submitSheet(q, u, body.data, image));
  return json(r, r.ok ? 200 : 409);
});
