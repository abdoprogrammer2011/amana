import { NextRequest } from "next/server";
import { z } from "zod";
import { ACTIVE_COMMITTEE_COOKIE, json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";

const Body = z.object({ committeeId: z.string().min(1).max(64) });

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["observer", "committee_head"]);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const assignment = (await db.query(
    `SELECT 1 FROM user_committee_assignments a
     JOIN exam_committees ec ON ec.committee_id=a.committee_id
    WHERE a.user_id=$1 AND a.committee_id=$2 AND ec.exam_id=$3`,
    [user.id, parsed.data.committeeId, user.exam_id],
  ))[0];
  if (!assignment) return json({ error: "committee_not_assigned" }, 403);
  const response = json({ ok: true });
  response.cookies.set(ACTIVE_COMMITTEE_COOKIE, parsed.data.committeeId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 43200,
  });
  return response;
});
