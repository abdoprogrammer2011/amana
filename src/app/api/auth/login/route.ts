import { NextRequest } from "next/server";
import { z } from "zod";
import { ACTIVE_COMMITTEE_COOKIE, SESSION_COOKIE, checkPassword, clientIp, json, makeSessionToken, rateLimit, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { setDatabasePrincipal } from "@/server/db-context";
import { verifyTotp } from "@/server/totp";
import { createHash } from "node:crypto";

const Body = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(200), code: z.string().trim().min(6).max(20).optional(), challenge: z.string().optional() });
const DUMMY = "scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

export const POST = route(async (req: NextRequest) => {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return json({ error: "bad_request" }, 400);
  const { username, password } = body.data;
  setDatabasePrincipal({ loginUsername: username });
  // Rate limits: per IP and per username (10 min windows).
  if (!rateLimit(`ip:${clientIp(req)}`, 30, 600_000) || !rateLimit(`user:${username.toLowerCase()}`, 8, 600_000)) return json({ error: "too_many_attempts" }, 429);
  const db = await getDb();
  const row = (await db.query("SELECT id, password_hash, role, totp_enabled, totp_secret, totp_recovery_codes FROM users WHERE username=$1", [username]))[0];
  const ok = checkPassword(password, row?.password_hash ?? DUMMY) && !!row; // constant work even for unknown users
  if (!ok) return json({ error: "invalid_credentials" }, 401);
  const requiresTwoFactor = Boolean(row.totp_enabled)
    && ["admin", "super_admin", "control", "grader", "governorate_admin", "directorate_admin", "venue_admin"].includes(row.role);
  if (requiresTwoFactor) {
    let verified = false;
    if (row.totp_secret && /^\d{6}$/.test(body.data.code ?? "") && verifyTotp(row.totp_secret, body.data.code!)) verified = true;
    if (!verified && body.data.code) {
      const normalized = body.data.code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      const hash = createHash("sha256").update(normalized).digest("hex");
      const codes = typeof row.totp_recovery_codes === "string" ? JSON.parse(row.totp_recovery_codes) : row.totp_recovery_codes ?? [];
      const matching = Array.isArray(codes) ? codes.find((item: { hash?: string; used?: boolean }) => item.hash === hash && !item.used) : undefined;
      if (matching) {
        const consumed = codes.map((item: { hash?: string; used?: boolean }) => item.hash === hash ? { ...item, used: true } : item);
        await db.query("UPDATE users SET totp_recovery_codes=$2::jsonb WHERE id=$1", [row.id, JSON.stringify(consumed)]);
        verified = true;
      }
    }
    if (!verified) {
      return json({ error: "totp_required", totpRequired: true }, 401);
    }
  }
  const res = json({ ok: true });
  res.cookies.set(SESSION_COOKIE, makeSessionToken(row.id), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 43200 });
  res.cookies.delete(ACTIVE_COMMITTEE_COOKIE);
  return res;
});
