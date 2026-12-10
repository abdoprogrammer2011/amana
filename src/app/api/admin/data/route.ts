import { NextRequest } from "next/server";
import { HttpError, json, requireRole, route } from "@/server/auth";
import { getDb } from "@/server/db";
import {
  archiveDataBatch,
  listDataArchives,
  listDataTargets,
  previewDataArchive,
  previewDataArchives,
  purgeDataArchive,
  restoreDataArchive,
  type DataArchiveKind,
} from "@/server/data-archives";

const KINDS = new Set<DataArchiveKind>([
  "exam_operations", "training", "user_account", "committee", "location", "whole_exam",
]);

function positiveInt(value: string | null, fallback: number, max: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
}

export const GET = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  if (user.role !== "admin" && user.role !== "super_admin") throw new HttpError(403, "forbidden");
  const db = await getDb();
  const params = req.nextUrl.searchParams;
  const action = params.get("action");

  if (action === "preview") {
    const kind = params.get("kind") as DataArchiveKind | null;
    const targetId = params.get("id")?.trim() ?? "";
    if (!kind || !KINDS.has(kind) || !targetId) throw new HttpError(400, "invalid_archive_target");
    return json(await previewDataArchive(db, kind, targetId, user));
  }

  const page = positiveInt(params.get("page"), 1, 100000);
  const pageSize = positiveInt(params.get("pageSize"), 40, 100);
  const target = params.get("target") ?? "exams";
  if (target === "archives") {
    if (user.role !== "super_admin") throw new HttpError(403, "forbidden");
    return json({ ...(await listDataArchives(db, page, pageSize, params.get("q") ?? "")), page, pageSize });
  }
  const supportedTargets = new Set(["exams", "users", "committees", "locations"]);
  if (!supportedTargets.has(target)) throw new HttpError(400, "invalid_target_type");
  const items = await listDataTargets(db, target, params.get("q") ?? "", page, pageSize);
  return json({ items, page, pageSize, hasMore: items.length === pageSize });
});

export const POST = route(async (req: NextRequest) => {
  const user = await requireRole(req, ["admin"]);
  if (user.role !== "admin" && user.role !== "super_admin") throw new HttpError(403, "forbidden");
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    throw new HttpError(400, "invalid_json");
  }

  const db = await getDb();
  const action = body.action;
  if (action === "preview") {
    const kind = body.kind;
    const targetIds = body.targetIds;
    if (typeof kind !== "string" || !KINDS.has(kind as DataArchiveKind) ||
        !Array.isArray(targetIds) || targetIds.length > 50 ||
        targetIds.some((id) => typeof id !== "string" || !id.trim())) {
      throw new HttpError(400, "invalid_archive_targets");
    }
    return json(await previewDataArchives(db, kind as DataArchiveKind, targetIds, user));
  }

  if (action === "archive") {
    const kind = body.kind;
    const targetIds = Array.isArray(body.targetIds)
      ? body.targetIds.every((id): id is string => typeof id === "string")
        ? body.targetIds.map((id) => id.trim())
        : []
      : typeof body.targetId === "string" ? [body.targetId.trim()] : [];
    const reason = typeof body.reason === "string" ? body.reason : "";
    if (typeof kind !== "string" || !KINDS.has(kind as DataArchiveKind) || !targetIds.length ||
        targetIds.some((id) => !id)) {
      throw new HttpError(400, "invalid_archive_target");
    }
    return json(await archiveDataBatch(db, kind as DataArchiveKind, targetIds, reason, user), 201);
  }

  if (action === "restore" || action === "purge") {
    if (user.role !== "super_admin") throw new HttpError(403, "forbidden");
    const archiveId = typeof body.archiveId === "string" ? body.archiveId.trim() : "";
    if (!archiveId) throw new HttpError(400, "invalid_archive_id");
    if (action === "restore") return json(await restoreDataArchive(db, archiveId, user));
    if (body.confirmation !== "حذف نهائي") throw new HttpError(400, "confirmation_required");
    return json(await purgeDataArchive(db, archiveId, user));
  }

  throw new HttpError(400, "invalid_action");
});
