/** Sessions, password hashing, role checks and rate limiting. Server only. */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getDb, Row } from "./db";
import { setDatabasePrincipal, withDatabaseContext } from "./db-context";

export type Role = "observer" | "committee_head" | "control" | "grader" | "admin" | "super_admin" | "governorate_admin" | "directorate_admin" | "venue_admin";
export type SessionUser = { id: string; username: string; display_name: string; role: Role; committee_id: string | null; exam_id: string | null; scope_node_id: string; must_change_password: boolean };
export const REGIONAL_ADMIN_ROLES: Role[] = ["governorate_admin", "directorate_admin", "venue_admin"];
export const isGlobalAdmin = (user: SessionUser) => user.role === "super_admin" || user.role === "admin";

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) { super(message); }
}

export const SESSION_COOKIE = "amana_session";
export const ACTIVE_COMMITTEE_COOKIE = "amana_committee";
const SESSION_TTL_S = 60 * 60 * 12;

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) throw new Error("SESSION_SECRET is not set");
  return s;
}

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const h = scryptSync(pw, salt, 32);
  return `scrypt$${salt.toString("base64")}$${h.toString("base64")}`;
}
export function checkPassword(pw: string, stored: string): boolean {
  const [alg, s, h] = stored.split("$");
  if (alg !== "scrypt") return false;
  const calc = scryptSync(pw, Buffer.from(s, "base64"), 32);
  const want = Buffer.from(h, "base64");
  return calc.length === want.length && timingSafeEqual(calc, want);
}

const sign = (data: string) => createHmac("sha256", secret()).update(data).digest("base64url");

export function makeSessionToken(uid: string): string {
  const body = Buffer.from(JSON.stringify({ uid, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_S })).toString("base64url");
  return `${body}.${sign(body)}`;
}
function readSessionToken(tok: string | undefined): string | null {
  if (!tok) return null;
  const [body, mac] = tok.split(".");
  if (!body || !mac) return null;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    return p.exp > Date.now() / 1000 ? p.uid : null;
  } catch { return null; }
}

export async function loadUser(uid: string, requestedCommitteeId?: string): Promise<SessionUser | null> {
  setDatabasePrincipal({ userId: uid });
  const db = await getDb();
  const row = (await db.query<Row>(
    `SELECT u.id, u.username, u.display_name, u.role, u.committee_id, u.scope_node_id, coalesce(u.exam_id, c.exam_id) AS exam_id
       , u.must_change_password
       FROM users u LEFT JOIN committees c ON c.id = u.committee_id WHERE u.id = $1`, [uid]))[0];
  if (!row) return null;
  setDatabasePrincipal({ role: String(row.role), scopeNodeId: String(row.scope_node_id) });
  const assignments = await db.query<{ committee_id: string }>(
    `SELECT a.committee_id FROM user_committee_assignments a
       JOIN exam_committees ec ON ec.committee_id=a.committee_id
      WHERE a.user_id=$1 AND ec.exam_id=coalesce($2, ec.exam_id)
      ORDER BY a.created_at, a.committee_id`,
    [uid, row.exam_id],
  );
  const committeeIds = assignments.map((assignment) => assignment.committee_id);
  if (row.committee_id && !committeeIds.includes(String(row.committee_id))) committeeIds.push(String(row.committee_id));
  const selectedCommittee = requestedCommitteeId && committeeIds.includes(requestedCommitteeId)
    ? requestedCommitteeId
    : committeeIds.length === 1 ? committeeIds[0] : null;
  const examId = selectedCommittee
    ? row.exam_id
    : row.exam_id;
  return {
    id: String(row.id),
    username: String(row.username),
    display_name: String(row.display_name),
    role: row.role as Role,
    scope_node_id: String(row.scope_node_id),
    committee_id: selectedCommittee,
    exam_id: examId ? String(examId) : null,
    must_change_password: Boolean(row.must_change_password),
  };
}

export async function currentUser(req: NextRequest): Promise<SessionUser | null> {
  const uid = readSessionToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (uid) setDatabasePrincipal({ userId: uid });
  return uid ? loadUser(uid, req.cookies.get(ACTIVE_COMMITTEE_COOKIE)?.value) : null;
}

/** Require a logged-in user with one of `roles`. Throws HttpError 401/403. */
export async function requireRole(req: NextRequest, roles: Role[]): Promise<SessionUser> {
  const u = await currentUser(req);
  if (!u) throw new HttpError(401, "unauthenticated");
  if (u.must_change_password) throw new HttpError(403, "password_change_required");
  const hasRole = roles.includes(u.role)
    || (u.role === "super_admin" && roles.includes("admin"))
    || (u.role === "admin" && roles.includes("super_admin"))
    || (roles.includes("admin") && REGIONAL_ADMIN_ROLES.includes(u.role));
  if (!hasRole) throw new HttpError(403, "forbidden");
  return u;
}

/** Row-level rule: observers and committee heads only touch their own committee. */
export function assertCommitteeAccess(u: SessionUser, committeeId: string | null | undefined) {
  if (u.role === "observer" || u.role === "committee_head") {
    if (!u.committee_id || u.committee_id !== committeeId) throw new HttpError(403, "other committee");
  }
}

// ---- rate limiting (in-memory sliding window; swap for Redis when running several instances) ----
const hits = new Map<string, number[]>();
export function rateLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= max) { hits.set(key, arr); return false; }
  arr.push(now);
  hits.set(key, arr);
  return true;
}
export function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
}

/** Wrap a route handler: converts HttpError and unexpected errors into JSON responses. */
export function route<A extends unknown[]>(fn: (req: NextRequest, ...a: A) => Promise<Response>) {
  return async (req: NextRequest, ...a: A): Promise<Response> => {
    return withDatabaseContext(async () => {
      try {
        return await fn(req, ...a);
      } catch (e) {
        if (e instanceof HttpError) return NextResponse.json({ error: e.message, ...e.extra }, { status: e.status });
        if (isDnsResolutionError(e)) {
          console.error("database DNS resolution failed", e.code);
          return NextResponse.json({
            error: "database_unavailable",
            message: "تعذر الاتصال بقاعدة البيانات. أعد المحاولة، وإذا استمرت المشكلة تواصل مع مسؤول النظام.",
          }, { status: 503 });
        }
        console.error("route error", e);
        return NextResponse.json({ error: "server_error" }, { status: 500 });
      }
    });
  };
}

function isDnsResolutionError(error: unknown): error is Error & { code: string; syscall: string } {
  if (typeof error !== "object" || error === null || !("code" in error) || !("syscall" in error)) return false;
  return error.syscall === "getaddrinfo"
    && typeof error.code === "string"
    && ["ENOENT", "ENOTFOUND", "EAI_AGAIN"].includes(error.code);
}

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status });
