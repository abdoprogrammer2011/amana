import { NextRequest } from "next/server";
import { json, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { setDatabasePrincipal } from "@/server/db-context";

/** Evidence image for a student's objection view: reachable only through that sheet's receipt token. */
export const GET = route(async (_req: NextRequest, ctx: { params: Promise<{ token: string; id: string }> }) => {
  const { token, id } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(token) || !/^[0-9a-f-]{36}$/.test(id)) return json({ error: "not_found" }, 404);
  setDatabasePrincipal({ receiptToken: token });
  const db = await getDb();
  const row = (await db.query(
    `SELECT i.mime, i.data
       FROM images i
       JOIN fingerprints f ON f.image_ref = i.id
       JOIN receipts r ON r.sheet_id = f.sheet_id
      WHERE r.token = $1 AND i.id = $2`, [token, id]))[0];
  if (!row) return json({ error: "not_found" }, 404);
  return new Response(Buffer.from(row.data), { headers: { "content-type": row.mime, "cache-control": "private, max-age=300" } });
});
