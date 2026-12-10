import { NextRequest } from "next/server";
import { z } from "zod";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";

const Body = z.object({ id: z.string(), note: z.string().min(3).max(500) });
export const POST = route(async (req: NextRequest) => {
  const u = await requireRole(req, ["admin"]);
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const r = await db.query("UPDATE flags SET status='resolved', resolved_by=$2, resolved_note=$3, resolved_at=now() WHERE id=$1 AND status='open' RETURNING id", [b.data.id, u.id, b.data.note]);
  return r.length ? json({ ok: true }) : json({ error: "not_open" }, 409);
});
