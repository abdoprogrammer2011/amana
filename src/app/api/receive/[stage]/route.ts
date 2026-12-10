import { NextRequest } from "next/server";
import { json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { ReceiveSchema, receiveSheet } from "@/server/domain";
import { readUpload } from "@/server/upload";

export const POST = route(async (req: NextRequest, ctx: { params: Promise<{ stage: string }> }) => {
  const { stage } = await ctx.params;
  if (stage !== "control_receive" && stage !== "grading_receive") return json({ error: "not_found" }, 404);
  const u = await requireRole(req, [stage === "control_receive" ? "control" : "grader"]);
  const { data, image } = await readUpload(req);
  const body = ReceiveSchema.safeParse(data);
  if (!body.success) return json({ error: "bad_request" }, 400);
  const db = await getDb();
  const r = await db.tx((q) => receiveSheet(q, u, stage, body.data, image));
  return json(r, r.ok || r.code === "mismatch" ? 200 : 409);
});
