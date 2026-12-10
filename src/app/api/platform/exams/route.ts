import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";

const Body = z.object({ name: z.string().trim().min(2).max(160) });

export const GET = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["super_admin"]);
  if (user.role !== "super_admin") return json({ error: "forbidden" }, 403);
  const db = await getDb();
  const exams = await db.query(
    `SELECT e.id, e.name, e.status, e.created_at,
            count(DISTINCT c.id)::int AS committee_count,
            count(DISTINCT s.id)::int AS sheet_count
       FROM exams e
       LEFT JOIN exam_committees ec ON ec.exam_id=e.id
       LEFT JOIN committees c ON c.id=ec.committee_id
       LEFT JOIN sheets s ON s.exam_id=e.id
      GROUP BY e.id ORDER BY e.created_at DESC`,
  );
  return json({ exams });
});

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["super_admin"]);
  if (user.role !== "super_admin") return json({ error: "forbidden" }, 403);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const id = randomUUID();
  const db = await getDb();
  await db.query("INSERT INTO exams(id, name) VALUES($1, $2)", [id, parsed.data.name]);
  return json({ exam: { id, name: parsed.data.name, status: "open" } }, 201);
});
