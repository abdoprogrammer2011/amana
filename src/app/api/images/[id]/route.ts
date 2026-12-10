import { NextRequest } from "next/server";
import { HttpError, json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";

/** Evidence images: staff roles; observers/heads only for their own committee's sheets. */
export const GET = route(async (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  const u = await requireRole(req, ["observer", "committee_head", "control", "grader", "admin"]);
  const { id } = await ctx.params;
  const db = await getDb();
  const row = (await db.query(
    `SELECT i.mime, i.data, b.committee_id FROM images i JOIN fingerprints f ON f.image_ref=i.id LEFT JOIN bindings b ON b.sheet_id=f.sheet_id WHERE i.id=$1`, [id]))[0];
  if (!row) return json({ error: "not_found" }, 404);
  if ((u.role === "observer" || u.role === "committee_head") && row.committee_id !== u.committee_id) throw new HttpError(403, "forbidden");
  return new Response(Buffer.from(row.data), { headers: { "content-type": row.mime, "cache-control": "private, max-age=3600" } });
});
