import { NextRequest } from "next/server";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { CloseSchema, closeCommittee } from "@/server/domain";

export const POST = route(async (req: NextRequest) => {
  const u = await requireRole(req, ["observer", "committee_head"]);
  const body = CloseSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const r = await db.tx((q) => closeCommittee(q, u, body.data));
  return json(r, r.ok ? 200 : 409);
});
