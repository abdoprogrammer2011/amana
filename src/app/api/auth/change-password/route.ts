import { NextRequest } from "next/server";
import { z } from "zod";
import { checkPassword, currentUser, hashPassword, HttpError, json, route } from "@/server/auth";
import { getDb, type Row } from "@/server/db";

const Body = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(12).max(200),
});

export const POST = route(async (req: NextRequest) => {
  const user = await currentUser(req);
  if (!user) throw new HttpError(401, "unauthenticated");
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const row = (await db.query<Row>("SELECT password_hash FROM users WHERE id=$1", [user.id]))[0];
  if (!row || !checkPassword(parsed.data.currentPassword, String(row.password_hash))) {
    return json({ error: "invalid_current_password" }, 400);
  }
  if (checkPassword(parsed.data.newPassword, String(row.password_hash))) {
    return json({ error: "password_unchanged" }, 400);
  }
  await db.query(
    "UPDATE users SET password_hash=$2, must_change_password=false WHERE id=$1",
    [user.id, hashPassword(parsed.data.newPassword)],
  );
  return json({ ok: true });
});
