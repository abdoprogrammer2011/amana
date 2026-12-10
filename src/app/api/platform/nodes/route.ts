import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { json, REGIONAL_ADMIN_ROLES, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import { canAccessNode } from "@/server/scopes";

const NodeType = z.literal("city");
const Body = z.object({
  name: z.string().trim().min(2).max(160),
  nodeType: NodeType,
  parentId: z.string().min(1).max(64),
});

const CHILD_TYPE: Record<string, string> = {
  governorate: "city",
};

export const GET = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const db = await getDb();
  const nodes = await db.query(
    "SELECT id, name, node_type, parent_id FROM org_nodes ORDER BY node_type, name",
  );
  return json({ nodes, scopeNodeId: user.scope_node_id });
});

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "bad_request" }, 400);
  const { name, nodeType, parentId } = parsed.data;
  const global = user.role === "super_admin" || user.role === "admin";
  if (!global && !REGIONAL_ADMIN_ROLES.includes(user.role)) return json({ error: "forbidden" }, 403);
  const db = await getDb();
  if (!(await canAccessNode(db, user, parentId))) return json({ error: "parent_out_of_scope" }, 403);
  const parent = (await db.query("SELECT id,node_type FROM org_nodes WHERE id=$1", [parentId]))[0];
  if (!parent || CHILD_TYPE[parent.node_type] !== nodeType) return json({ error: "invalid_parent" }, 400);
  const allowedByRole = global
    || (user.role === "governorate_admin" && nodeType === "city" && parentId === user.scope_node_id);
  if (!allowedByRole) return json({ error: "forbidden" }, 403);
  const duplicate = (await db.query(
    "SELECT 1 FROM org_nodes WHERE parent_id=$1 AND lower(name)=lower($2)",
    [parentId, name],
  )).length > 0;
  if (duplicate) return json({ error: "node_exists" }, 409);

  const id = randomUUID();
  await db.query(
    "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES($1,$2,$3,$4)",
    [id, name, nodeType, parentId],
  );
  return json({ node: { id, name, node_type: nodeType, parent_id: parentId } }, 201);
});
