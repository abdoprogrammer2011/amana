import { NextRequest } from "next/server";
import { z } from "zod";
import { currentUser, json, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { generateTotpSecret, totpUri, verifyTotp } from "@/server/totp";
import { createHash, randomBytes } from "node:crypto";

const codeHash = (code: string) => createHash("sha256").update(code.replace(/[^A-Za-z0-9]/g,"").toUpperCase()).digest("hex");
const recoveryCode = () => `${randomBytes(4).toString("hex").toUpperCase()}-${randomBytes(4).toString("hex").toUpperCase()}`;

export const GET = route(async (req: NextRequest) => {
  const user = await currentUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  const db = await getDb();
  const row = (await db.query<{ totp_secret: string | null; totp_enabled: boolean }>(
    "SELECT totp_secret,totp_enabled FROM users WHERE id=$1",
    [user.id],
  ))[0];
  if (row?.totp_enabled) return json({ enabled: true });
  let secret = row?.totp_secret;
  if (!secret) {
    secret = generateTotpSecret();
    await db.query("UPDATE users SET totp_secret=$2 WHERE id=$1", [user.id, secret]);
  }
  return json({ enabled: false, secret, uri: totpUri(secret, user.username) });
});

export const POST = route(async (req: NextRequest) => {
  const user = await currentUser(req);
  if (!user) return json({ error: "unauthenticated" }, 401);
  const parsed = z.object({
    code: z.string().regex(/^\d{6}$/).optional(),
    action: z.enum(["enable","regenerate_recovery"]).optional(),
  }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const row = (await db.query<{ totp_secret: string | null; totp_enabled: boolean; totp_recovery_codes: unknown }>("SELECT totp_secret,totp_enabled,totp_recovery_codes FROM users WHERE id=$1", [user.id]))[0];
  if (parsed.data.action === "regenerate_recovery") {
    if (!row?.totp_enabled) return json({ error: "2fa_not_enabled" }, 400);
    const codes = Array.from({ length: 10 }, recoveryCode);
    await db.query(
      "UPDATE users SET totp_recovery_codes=$2::jsonb WHERE id=$1",
      [user.id, JSON.stringify(codes.map((code) => ({ hash: codeHash(code), used: false })))],
    );
    return json({ recoveryCodes: codes });
  }
  if (!parsed.data.code) return json({ error: "bad_request" }, 400);
  if (!row?.totp_secret) return json({ error: "setup_required" }, 400);
  if (!verifyTotp(row.totp_secret, parsed.data.code)) return json({ error: "invalid_totp" }, 401);
  const codes = Array.from({ length: 10 }, recoveryCode);
  await db.query(
    "UPDATE users SET totp_enabled=true,totp_enabled_at=now(),totp_recovery_codes=$2::jsonb WHERE id=$1",
    [user.id, JSON.stringify(codes.map((code) => ({ hash: codeHash(code), used: false })))],
  );
  return json({ enabled: true, recoveryCodes: codes });
});
