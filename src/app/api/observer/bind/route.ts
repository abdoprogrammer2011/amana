import { NextRequest } from "next/server";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { BindSchema, bindSheet } from "@/server/domain";

export const POST = route(async (req: NextRequest) => {
  const u = await requireRole(req, ["observer", "committee_head"]);
  const body = BindSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return json({ error: "bad_request", issues: body.error.issues.map((i) => i.path.join(".")) }, 400);
  const db = await getDb();
  const r = await db.tx((q) => bindSheet(q, u, body.data));
  return json(r, r.ok ? 200 : 409);
});
