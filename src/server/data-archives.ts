import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword, HttpError, type SessionUser } from "./auth";
import type { Db, Queryable, Row } from "./db";

export type DataArchiveKind =
  | "exam_operations"
  | "training"
  | "user_account"
  | "committee"
  | "location"
  | "whole_exam";

type DataScope = {
  examId: string | null;
  committeeIds: string[] | null;
  nodeIds: string[] | null;
};

type TargetInfo = {
  id: string;
  label: string;
  scope: DataScope;
  nodeOrder?: string[];
  committees: Row[];
  accounts: Row[];
  assignments: Row[];
};

type TablePlan = {
  table: string;
  selectSql: string;
  params: unknown[];
  deleteSql?: string;
  deleteParams?: unknown[];
};

function compactParams(sql: string, params: unknown[]) {
  const indexes = [...new Set([...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])))].sort((a, b) => a - b);
  const mapped = new Map(indexes.map((index, position) => [index, position + 1]));
  return {
    sql: sql.replace(/\$(\d+)/g, (_, index: string) => `$${mapped.get(Number(index))}`),
    params: indexes.map((index) => params[index - 1]),
  };
}

type ArchivePayload = {
  tables: Record<string, Row[]>;
  accounts: { user: Row; tombstoneUsername: string }[];
  usersExamLinks: { id: string; exam_id: string }[];
  committeeExamLinks: { id: string; exam_id: string }[];
  nodeOrder: string[];
  preservedReferences: {
    audit: { id: string; exam_id: string | null; committee_id: string | null }[];
    offline: { id: string; exam_id: string | null; committee_id: string | null }[];
  };
};

const ROOT_NODE_ID = "org-ministry-eg";
const PROTECTED_ROLES = new Set([
  "admin", "super_admin",
]);
const RESTORE_ORDER = [
  "exams",
  "org_nodes",
  "committees",
  "sheet_layouts",
  "sheet_templates",
  "exam_venue_assignments",
  "exam_committees",
  "committee_serial_ranges",
  "images",
  "sheets",
  "bindings",
  "fingerprints",
  "receipts",
  "custody_events",
  "flags",
  "grades",
  "committee_closures",
  "committee_distribution_events",
  "print_jobs",
  "print_artifacts",
  "sheet_replacements",
  "manual_entry_events",
  "training_sessions",
  "exam_committee_summary",
  "user_committee_assignments",
] as const;
const ARCHIVABLE_TABLES = new Set<string>(RESTORE_ORDER);

function assertGlobalAdmin(user: SessionUser) {
  if (user.role !== "admin" && user.role !== "super_admin") {
    throw new HttpError(403, "forbidden");
  }
}

function scopeParams(scope: DataScope) {
  return [scope.examId, scope.committeeIds, scope.nodeIds];
}

function examOrCommittee(alias = "") {
  const prefix = alias ? `${alias}.` : "";
  return `((${prefix}exam_id = $1 AND $1::text IS NOT NULL)
    OR (${prefix}committee_id = ANY($2::text[]) AND $2::text[] IS NOT NULL))`;
}

function scopedSheets(alias = "") {
  const prefix = alias ? `${alias}.` : "";
  return `SELECT id FROM sheets
    WHERE (($1::text IS NOT NULL AND ${prefix}exam_id = $1)
      OR ($2::text[] IS NOT NULL AND ${prefix}committee_id = ANY($2::text[])))`;
}

async function targetInfo(db: Queryable, kind: DataArchiveKind, targetId: string, lock = false): Promise<TargetInfo> {
  if (kind === "user_account") {
    const user = (await db.query<Row>(
      `SELECT * FROM users
       WHERE id=$1 AND role NOT IN
         ('admin','super_admin') AND left(username,9) <> 'archived_'${lock ? " FOR UPDATE" : ""}`,
      [targetId],
    ))[0];
    if (!user) throw new HttpError(404, "target_not_found");
    const assignments = await db.query<Row>(
      "SELECT * FROM user_committee_assignments WHERE user_id=$1 ORDER BY committee_id",
      [targetId],
    );
    return {
      id: targetId,
      label: `${String(user.display_name)} (${String(user.username)})`,
      scope: { examId: null, committeeIds: null, nodeIds: null },
      committees: [],
      accounts: [user],
      assignments,
    };
  }

  if (kind === "exam_operations" || kind === "training" || kind === "whole_exam") {
    const exam = (await db.query<Row>(
      `SELECT id,name FROM exams WHERE id=$1${lock ? " FOR UPDATE" : ""}`,
      [targetId],
    ))[0];
    if (!exam) throw new HttpError(404, "target_not_found");
    const scope: DataScope = { examId: String(exam.id), committeeIds: null, nodeIds: null };
    const committees = kind === "training"
      ? await db.query<Row>(
        `SELECT c.id,c.name,c.org_node_id FROM exam_committees ec
         JOIN committees c ON c.id=ec.committee_id WHERE ec.exam_id=$1 ORDER BY c.name,c.id`,
        [targetId],
      )
      : [];
    return {
      id: String(exam.id),
      label: String(exam.name),
      scope,
      committees,
      accounts: [],
      assignments: [],
    };
  }

  let nodeId: string;
  let label: string;
  if (kind === "committee") {
    const committee = (await db.query<Row>(
      `SELECT c.id,c.name,c.org_node_id,n.name AS node_name
       FROM committees c JOIN org_nodes n ON n.id=c.org_node_id WHERE c.id=$1${lock ? " FOR UPDATE OF c" : ""}`,
      [targetId],
    ))[0];
    if (!committee) throw new HttpError(404, "target_not_found");
    nodeId = String(committee.org_node_id);
    label = `لجنة ${String(committee.name)} — ${String(committee.node_name)}`;
  } else {
    const node = (await db.query<Row>(
      `SELECT id,name,node_type FROM org_nodes WHERE id=$1 AND node_type <> 'ministry'${lock ? " FOR UPDATE" : ""}`,
      [targetId],
    ))[0];
    if (!node) throw new HttpError(404, "target_not_found");
    nodeId = String(node.id);
    label = `${String(node.name)} (${String(node.node_type)})`;
  }

  const paths = await db.query<{ descendant_id: string; depth: number }>(
    `SELECT descendant_id,depth FROM org_node_closure
     WHERE ancestor_id=$1 ORDER BY depth,descendant_id`,
    [nodeId],
  );
  const nodeOrder = paths.map((row) => row.descendant_id);
  if (!nodeOrder.length) throw new HttpError(409, "scope_tree_missing");

  const nodes = await db.query<Row>(
    `SELECT id,name,node_type,parent_id FROM org_nodes WHERE id=ANY($1::text[])${lock ? " FOR UPDATE" : ""}`,
    [nodeOrder],
  );
  const nodeById = new Map(nodes.map((row) => [String(row.id), row]));
  const committees = await db.query<Row>(
    `SELECT c.* FROM committees c WHERE c.org_node_id=ANY($1::text[]) ORDER BY c.name,c.id${lock ? " FOR UPDATE OF c" : ""}`,
    [nodeOrder],
  );
  if (kind === "committee" && committees.length !== 1) throw new HttpError(409, "committee_scope_invalid");
  const committeeIds = committees.map((row) => String(row.id));
  const accounts = committeeIds.length
    ? await db.query<Row>(
      `SELECT DISTINCT u.* FROM users u
       LEFT JOIN user_committee_assignments a ON a.user_id=u.id
       WHERE u.scope_node_id=ANY($1::text[])
          OR u.committee_id=ANY($2::text[])
          OR a.committee_id=ANY($2::text[])
       ORDER BY u.id`,
      [nodeOrder, committeeIds],
    )
    : await db.query<Row>(
      "SELECT * FROM users WHERE scope_node_id=ANY($1::text[]) ORDER BY id",
      [nodeOrder],
    );
  if (accounts.some((account) => PROTECTED_ROLES.has(String(account.role)))) {
    throw new HttpError(409, "protected_admin_in_scope");
  }
  const userIds = accounts.map((row) => String(row.id));
  if (lock && userIds.length) {
    await db.query("SELECT id FROM users WHERE id=ANY($1::text[]) FOR UPDATE", [userIds]);
  }
  const assignments = userIds.length
    ? await db.query<Row>(
      `SELECT * FROM user_committee_assignments
       WHERE user_id=ANY($1::text[]) ORDER BY user_id,committee_id`,
      [userIds],
    )
    : [];
  const scope: DataScope = {
    examId: null,
    committeeIds: committeeIds.length ? committeeIds : null,
    nodeIds: nodeOrder,
  };
  return {
    id: targetId,
    label,
    scope,
    nodeOrder: nodeOrder.filter((id) => nodeById.has(id)),
    committees,
    accounts,
    assignments,
  };
}

function tablePlans(kind: DataArchiveKind, info: TargetInfo): TablePlan[] {
  const scope = info.scope;
  const params = scopeParams(scope);
  const sheetIds = scopedSheets();
  const plans: TablePlan[] = [];
  const add = (table: string, selectSql: string, deleteSql?: string, extraParams: unknown[] = params) => {
    const select = compactParams(selectSql, extraParams);
    const remove = deleteSql ? compactParams(deleteSql, extraParams) : undefined;
    plans.push({
      table,
      selectSql: select.sql,
      params: select.params,
      deleteSql: remove?.sql,
      deleteParams: remove?.params,
    });
  };

  if (kind === "training") {
    add(
      "training_sessions",
      `SELECT * FROM training_sessions WHERE ${examOrCommittee()}`,
      `DELETE FROM training_sessions WHERE ${examOrCommittee()}`,
    );
    return plans;
  }

  const examWide = kind === "exam_operations" || kind === "whole_exam";
  const committeeScope = kind === "committee" || kind === "location";
  const allOperations = kind !== "user_account";

  if (!allOperations) {
    const userIds = [info.id];
    add(
      "user_committee_assignments",
      "SELECT * FROM user_committee_assignments WHERE user_id=ANY($4::text[])",
      "DELETE FROM user_committee_assignments WHERE user_id=ANY($4::text[])",
      [...params, userIds],
    );
    return plans;
  }

  const sheetFilter = `(${sheetIds})`;
  const eventFilter = `(${examOrCommittee()} OR sheet_id IN (${sheetIds}))`;
  add("sheets", `SELECT * FROM sheets WHERE ${examOrCommittee()}`, `DELETE FROM sheets WHERE ${examOrCommittee()}`);
  add(
    "bindings",
    `SELECT * FROM bindings WHERE sheet_id IN (${sheetIds})`,
    `DELETE FROM bindings WHERE sheet_id IN (${sheetIds})`,
  );
  add(
    "fingerprints",
    `SELECT * FROM fingerprints WHERE sheet_id IN (${sheetIds})`,
    `DELETE FROM fingerprints WHERE sheet_id IN (${sheetIds})`,
  );
  add(
    "images",
    `SELECT i.* FROM images i
     WHERE EXISTS (
       SELECT 1 FROM fingerprints f WHERE f.image_ref=i.id AND f.sheet_id IN ${sheetFilter}
     )
     AND NOT EXISTS (
       SELECT 1 FROM fingerprints other
       WHERE other.image_ref=i.id AND other.sheet_id NOT IN ${sheetFilter}
     )`,
    "DELETE FROM images WHERE id=ANY($4::text[])",
    [...params, []],
  );
  add(
    "custody_events",
    `SELECT * FROM custody_events WHERE ${eventFilter}`,
  );
  add(
    "flags",
    `SELECT * FROM flags WHERE ${examOrCommittee()} OR sheet_id IN (${sheetIds})`,
    `DELETE FROM flags WHERE ${examOrCommittee()} OR sheet_id IN (${sheetIds})`,
  );
  add(
    "receipts",
    `SELECT * FROM receipts WHERE sheet_id IN (${sheetIds})`,
    `DELETE FROM receipts WHERE sheet_id IN (${sheetIds})`,
  );
  add(
    "committee_closures",
    `SELECT * FROM committee_closures WHERE ${examOrCommittee()}`,
    `DELETE FROM committee_closures WHERE ${examOrCommittee()}`,
  );
  add(
    "grades",
    `SELECT * FROM grades WHERE sheet_id IN (${sheetIds})`,
    `DELETE FROM grades WHERE sheet_id IN (${sheetIds})`,
  );
  add(
    "committee_distribution_events",
    `SELECT * FROM committee_distribution_events WHERE ${examOrCommittee()}`,
    `DELETE FROM committee_distribution_events WHERE ${examOrCommittee()}`,
  );
  add(
    "print_jobs",
    `SELECT * FROM print_jobs
     WHERE ($1::text IS NOT NULL AND exam_id=$1)
        OR ($2::text[] IS NOT NULL AND committee_id=ANY($2::text[]))
        OR ($3::text[] IS NOT NULL AND venue_node_id=ANY($3::text[]))`,
    `DELETE FROM print_jobs
     WHERE ($1::text IS NOT NULL AND exam_id=$1)
        OR ($2::text[] IS NOT NULL AND committee_id=ANY($2::text[]))
        OR ($3::text[] IS NOT NULL AND venue_node_id=ANY($3::text[]))`,
  );
  add(
    "print_artifacts",
    `SELECT * FROM print_artifacts WHERE job_id IN (
       SELECT id FROM print_jobs
       WHERE ($1::text IS NOT NULL AND exam_id=$1)
          OR ($2::text[] IS NOT NULL AND committee_id=ANY($2::text[]))
          OR ($3::text[] IS NOT NULL AND venue_node_id=ANY($3::text[]))
     )`,
    `DELETE FROM print_artifacts WHERE job_id IN (
       SELECT id FROM print_jobs
       WHERE ($1::text IS NOT NULL AND exam_id=$1)
          OR ($2::text[] IS NOT NULL AND committee_id=ANY($2::text[]))
          OR ($3::text[] IS NOT NULL AND venue_node_id=ANY($3::text[]))
     )`,
  );
  add(
    "sheet_replacements",
    `SELECT * FROM sheet_replacements WHERE ${examOrCommittee()}`,
  );
  add(
    "manual_entry_events",
    `SELECT * FROM manual_entry_events WHERE ${examOrCommittee()} OR sheet_id IN (${sheetIds})`,
  );
  if (kind === "whole_exam" || committeeScope) {
    add(
      "training_sessions",
      `SELECT * FROM training_sessions WHERE ${examOrCommittee()}`,
      `DELETE FROM training_sessions WHERE ${examOrCommittee()}`,
    );
  }
  add(
    "exam_committee_summary",
    `SELECT * FROM exam_committee_summary WHERE ${examOrCommittee()}`,
    `DELETE FROM exam_committee_summary WHERE ${examOrCommittee()}`,
  );

  if (examWide) {
    add("sheet_layouts", "SELECT * FROM sheet_layouts WHERE exam_id=$1", "DELETE FROM sheet_layouts WHERE exam_id=$1");
    add("sheet_templates", "SELECT * FROM sheet_templates WHERE exam_id=$1", "DELETE FROM sheet_templates WHERE exam_id=$1");
  }
  if (kind === "whole_exam") {
    add("exam_venue_assignments", "SELECT * FROM exam_venue_assignments WHERE exam_id=$1", "DELETE FROM exam_venue_assignments WHERE exam_id=$1");
    add("exam_committees", "SELECT * FROM exam_committees WHERE exam_id=$1", "DELETE FROM exam_committees WHERE exam_id=$1");
    add(
      "committee_serial_ranges",
      "SELECT * FROM committee_serial_ranges WHERE exam_id=$1",
      "DELETE FROM committee_serial_ranges WHERE exam_id=$1",
    );
    add("exams", "SELECT * FROM exams WHERE id=$1", "DELETE FROM exams WHERE id=$1");
  }
  if (committeeScope) {
    const committeeIds = scope.committeeIds ?? [];
    const nodeIds = scope.nodeIds ?? [];
    const nestedParams = [...params, committeeIds];
    add(
      "exam_committees",
      "SELECT * FROM exam_committees WHERE committee_id=ANY($2::text[])",
      "DELETE FROM exam_committees WHERE committee_id=ANY($2::text[])",
    );
    add(
      "committee_serial_ranges",
      "SELECT * FROM committee_serial_ranges WHERE committee_id=ANY($2::text[])",
      "DELETE FROM committee_serial_ranges WHERE committee_id=ANY($2::text[])",
    );
    add(
      "exam_venue_assignments",
      "SELECT * FROM exam_venue_assignments WHERE venue_node_id=ANY($3::text[])",
      "DELETE FROM exam_venue_assignments WHERE venue_node_id=ANY($3::text[])",
    );
    add(
      "committees",
      "SELECT * FROM committees WHERE org_node_id=ANY($3::text[])",
      "DELETE FROM committees WHERE org_node_id=ANY($3::text[])",
    );
    add(
      "org_nodes",
      `SELECT n.* FROM org_nodes n
       JOIN org_node_closure path ON path.descendant_id=n.id
       WHERE path.ancestor_id=$4
       ORDER BY path.depth`,
      undefined,
      [...params, info.nodeOrder?.[0] ?? ""],
    );
    plans[plans.length - 1].deleteSql = "DELETE FROM org_nodes WHERE id=ANY($3::text[])";
    plans[plans.length - 1].deleteParams = [...params, nodeIds];

    const userIds = info.accounts.map((account) => String(account.id));
    add(
      "user_committee_assignments",
      "SELECT * FROM user_committee_assignments WHERE committee_id=ANY($2::text[]) OR user_id=ANY($4::text[])",
      "DELETE FROM user_committee_assignments WHERE committee_id=ANY($2::text[]) OR user_id=ANY($4::text[])",
      [...params, userIds],
    );
  }
  return plans;
}

function safeUser(row: Row): Row {
  const {
    password_hash: _passwordHash,
    totp_secret: _totpSecret,
    totp_recovery_codes: _totpRecoveryCodes,
    ...safe
  } = row;
  return safe;
}

function encodeBinaryRows(table: string, rows: Row[]): Row[] {
  if (table !== "images" && table !== "print_artifacts") return rows;
  return rows.map((row) => {
    const data = row.data;
    return {
      ...row,
      data: data == null ? null : `\\x${Buffer.from(data).toString("hex")}`,
    };
  });
}

function plansWithDeleteOrder(plans: TablePlan[]) {
  const order = [
    "print_artifacts", "sheet_replacements", "manual_entry_events", "training_sessions",
    "committee_distribution_events", "committee_closures", "grades", "receipts",
    "flags", "fingerprints", "bindings", "custody_events", "images", "print_jobs",
    "exam_committee_summary", "sheets", "sheet_layouts", "sheet_templates",
    "exam_venue_assignments", "committee_serial_ranges", "exam_committees",
    "user_committee_assignments", "exams", "committees", "org_nodes",
  ];
  return [...plans].sort((a, b) => order.indexOf(a.table) - order.indexOf(b.table));
}

async function collectPayload(
  tx: Queryable,
  kind: DataArchiveKind,
  info: TargetInfo,
): Promise<{ payload: ArchivePayload; counts: Record<string, number> }> {
  const plans = tablePlans(kind, info);
  const tables: Record<string, Row[]> = {};
  const counts: Record<string, number> = {};
  for (const plan of plans) {
    const rows = await tx.query<Row>(plan.selectSql, plan.params);
    tables[plan.table] = encodeBinaryRows(plan.table, rows);
    counts[plan.table] = rows.length;
  }

  const accounts = (kind === "user_account" || kind === "committee" || kind === "location")
    ? info.accounts.map((user) => ({
      user: safeUser(user),
      tombstoneUsername: `archived_${randomUUID().replaceAll("-", "")}`,
    }))
    : [];
  if (accounts.length) {
    counts.accounts = accounts.length;
    tables.user_committee_assignments ??= [];
    const ids = accounts.map((item) => String(item.user.id));
    const assignments = await tx.query<Row>(
      `SELECT * FROM user_committee_assignments
       WHERE user_id=ANY($1::text[]) ORDER BY user_id,committee_id`,
      [ids],
    );
    tables.user_committee_assignments = assignments;
    counts.user_committee_assignments = assignments.length;
  }

  const usersExamLinks = kind === "whole_exam"
    ? (await tx.query<Row>("SELECT id,exam_id FROM users WHERE exam_id=$1", [info.id]))
      .map((row) => ({ id: String(row.id), exam_id: String(row.exam_id) }))
    : [];
  counts.users_exam_links = usersExamLinks.length;
  const committeeExamLinks = kind === "whole_exam"
    ? (await tx.query<Row>("SELECT id,exam_id FROM committees WHERE exam_id=$1", [info.id]))
      .map((row) => ({ id: String(row.id), exam_id: String(row.exam_id) }))
    : [];
  counts.committee_exam_links = committeeExamLinks.length;

  const preservedReferences = {
    audit: [] as ArchivePayload["preservedReferences"]["audit"],
    offline: [] as ArchivePayload["preservedReferences"]["offline"],
  };
  if (kind === "whole_exam") {
    preservedReferences.audit = await tx.query<ArchivePayload["preservedReferences"]["audit"][number]>(
      "SELECT id,exam_id,committee_id FROM admin_audit_log WHERE exam_id=$1",
      [info.id],
    );
    preservedReferences.offline = await tx.query<ArchivePayload["preservedReferences"]["offline"][number]>(
      "SELECT id,exam_id,committee_id FROM offline_event_log WHERE exam_id=$1",
      [info.id],
    );
  } else if (kind === "committee" || kind === "location") {
    const ids = info.scope.committeeIds ?? [];
    preservedReferences.audit = ids.length
      ? await tx.query<ArchivePayload["preservedReferences"]["audit"][number]>(
        "SELECT id,exam_id,committee_id FROM admin_audit_log WHERE committee_id=ANY($1::text[])",
        [ids],
      )
      : [];
    preservedReferences.offline = ids.length
      ? await tx.query<ArchivePayload["preservedReferences"]["offline"][number]>(
        "SELECT id,exam_id,committee_id FROM offline_event_log WHERE committee_id=ANY($1::text[])",
        [ids],
      )
      : [];
  }
  counts.admin_audit_links = preservedReferences.audit.length;
  counts.offline_event_links = preservedReferences.offline.length;
  return {
    payload: {
      tables, accounts, usersExamLinks, committeeExamLinks,
      nodeOrder: info.nodeOrder ?? [], preservedReferences,
    },
    counts,
  };
}

async function collectCounts(tx: Queryable, kind: DataArchiveKind, info: TargetInfo) {
  const counts: Record<string, number> = {};
  for (const plan of tablePlans(kind, info)) {
    const result = (await tx.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM (${plan.selectSql}) archive_rows`,
      plan.params,
    ))[0];
    counts[plan.table] = result?.count ?? 0;
  }
  if (kind === "user_account" || kind === "committee" || kind === "location") {
    counts.accounts = info.accounts.length;
    counts.user_committee_assignments = info.assignments.length;
  }
  if (kind === "whole_exam") {
    counts.users_exam_links = (await tx.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM users WHERE exam_id=$1",
      [info.id],
    ))[0]?.count ?? 0;
  }
  return counts;
}

async function preserveCustodyEvidence(tx: Queryable, archiveId: string, rows: Row[]) {
  for (const row of rows) {
    await tx.query(
      `INSERT INTO data_archive_evidence(id,archive_id,evidence_type,event_id,payload)
       VALUES($1,$2,'custody_event',$3,$4::jsonb)
       ON CONFLICT (archive_id,evidence_type,event_id) DO NOTHING`,
      [randomUUID(), archiveId, String(row.id), JSON.stringify(row)],
    );
  }
}

async function insertArchiveEvent(
  tx: Queryable,
  archiveId: string,
  eventType: "archived" | "restored" | "purged",
  actor: SessionUser,
  details: Record<string, unknown>,
) {
  await tx.query(
    `INSERT INTO data_archive_events(id,archive_id,event_type,actor_id,actor_name,actor_role,details)
     VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,
    [randomUUID(), archiveId, eventType, actor.id, actor.display_name, actor.role, JSON.stringify(details)],
  );
}

async function archiveAccountRows(tx: Queryable, accounts: ArchivePayload["accounts"]) {
  for (const item of accounts) {
    await tx.query(
      `UPDATE users SET username=$2,display_name='حساب مؤرشف',role='observer',
         committee_id=NULL,exam_id=NULL,scope_node_id=$3,must_change_password=true,
         password_hash=$4,totp_secret=NULL,totp_enabled=false,totp_enabled_at=NULL,
         totp_recovery_codes='[]'::jsonb
       WHERE id=$1`,
      [
        item.user.id,
        item.tombstoneUsername,
        ROOT_NODE_ID,
        hashPassword(randomBytes(32).toString("base64url")),
      ],
    );
  }
}

async function clearPreservedReferences(
  tx: Queryable,
  kind: DataArchiveKind,
  info: TargetInfo,
  payload: ArchivePayload,
) {
  if (kind === "whole_exam") {
    await tx.query("UPDATE users SET exam_id=NULL WHERE exam_id=$1", [info.id]);
    await tx.query("UPDATE committees SET exam_id=NULL WHERE exam_id=$1", [info.id]);
    await tx.query("UPDATE admin_audit_log SET exam_id=NULL WHERE exam_id=$1", [info.id]);
    await tx.query("UPDATE offline_event_log SET exam_id=NULL WHERE exam_id=$1", [info.id]);
    await tx.query("UPDATE custody_events SET exam_id=NULL,sheet_id=NULL WHERE exam_id=$1", [info.id]);
    await tx.query("UPDATE manual_entry_events SET exam_id=NULL,sheet_id=NULL,committee_id=NULL WHERE exam_id=$1", [info.id]);
    await tx.query("UPDATE sheet_replacements SET exam_id=NULL,old_sheet_id=NULL,replacement_sheet_id=NULL,committee_id=NULL WHERE exam_id=$1", [info.id]);
  } else if (kind === "committee" || kind === "location") {
    const ids = info.scope.committeeIds ?? [];
    if (!ids.length) return;
    await tx.query("UPDATE users SET committee_id=NULL WHERE committee_id=ANY($1::text[])", [ids]);
    await tx.query("UPDATE admin_audit_log SET committee_id=NULL WHERE committee_id=ANY($1::text[])", [ids]);
    await tx.query("UPDATE offline_event_log SET committee_id=NULL WHERE committee_id=ANY($1::text[])", [ids]);
    await tx.query(
      "UPDATE custody_events SET sheet_id=NULL WHERE id=ANY($1::text[])",
      [(payload.tables.custody_events ?? []).map((row) => row.id)],
    );
    await tx.query(
      "UPDATE manual_entry_events SET sheet_id=NULL,committee_id=NULL WHERE id=ANY($1::text[])",
      [(payload.tables.manual_entry_events ?? []).map((row) => row.id)],
    );
    await tx.query(
      "UPDATE sheet_replacements SET old_sheet_id=NULL,replacement_sheet_id=NULL,committee_id=NULL WHERE id=ANY($1::text[])",
      [(payload.tables.sheet_replacements ?? []).map((row) => row.id)],
    );
  } else if (kind === "exam_operations") {
    const sheetIds = (payload.tables.sheets ?? []).map((row) => row.id);
    if (sheetIds.length) {
      await tx.query("UPDATE custody_events SET sheet_id=NULL WHERE sheet_id=ANY($1::text[])", [sheetIds]);
      await tx.query("UPDATE manual_entry_events SET sheet_id=NULL WHERE sheet_id=ANY($1::text[])", [sheetIds]);
      await tx.query(
        "UPDATE sheet_replacements SET old_sheet_id=NULL WHERE old_sheet_id=ANY($1::text[])",
        [sheetIds],
      );
      await tx.query(
        "UPDATE sheet_replacements SET replacement_sheet_id=NULL WHERE replacement_sheet_id=ANY($1::text[])",
        [sheetIds],
      );
    }
  }
}

async function deleteArchiveSourceRows(tx: Queryable, plans: TablePlan[], payload: ArchivePayload) {
  for (const plan of plansWithDeleteOrder(plans)) {
    if (!plan.deleteSql) continue;
    if (plan.table === "images") {
      const ids = (payload.tables.images ?? []).map((row) => String(row.id));
      if (ids.length) await tx.query("DELETE FROM images WHERE id=ANY($1::text[])", [ids]);
      continue;
    }
    if (plan.table === "org_nodes") {
      const rows = payload.tables.org_nodes ?? [];
      const depth = new Map(payload.nodeOrder.map((id, index) => [id, index]));
      const ids = rows.map((row) => String(row.id)).sort((a, b) => (depth.get(b) ?? 0) - (depth.get(a) ?? 0));
      for (const id of ids) await tx.query("DELETE FROM org_nodes WHERE id=$1", [id]);
      continue;
    }
    await tx.query(plan.deleteSql, plan.deleteParams);
  }
}

export async function previewDataArchive(
  db: Db,
  kind: DataArchiveKind,
  targetId: string,
  actor: SessionUser,
) {
  assertGlobalAdmin(actor);
  return db.tx(async (tx) => {
    const { items, affectedExams } = await previewDataArchivesInTransaction(tx, kind, [targetId]);
    return { ...items[0], affectedExams };
  });
}

async function previewDataArchivesInTransaction(
  tx: Queryable,
  kind: DataArchiveKind,
  targetIds: string[],
) {
  const infos: TargetInfo[] = [];
  for (const targetId of targetIds) infos.push(await targetInfo(tx, kind, targetId));
  if (kind === "location") {
    const selected = new Set(targetIds);
    for (const targetId of targetIds) {
      const descendants = await tx.query<{ descendant_id: string }>(
        "SELECT descendant_id FROM org_node_closure WHERE ancestor_id=$1",
        [targetId],
      );
      if (descendants.some(({ descendant_id }) => descendant_id !== targetId && selected.has(descendant_id))) {
        throw new HttpError(409, "overlapping_targets");
      }
    }
  }

  const counts: Record<string, number> = {};
  const exams = new Map<string, { id: string; name: string }>();
  const items: { target: { id: string; label: string }; counts: Record<string, number> }[] = [];
  for (const info of infos) {
    const itemCounts = await collectCounts(tx, kind, info);
    for (const [table, count] of Object.entries(itemCounts)) counts[table] = (counts[table] ?? 0) + count;
    const affectedExams = info.scope.committeeIds?.length
      ? await tx.query<{ id: string; name: string }>(
        `SELECT DISTINCT e.id,e.name FROM exam_committees ec JOIN exams e ON e.id=ec.exam_id
         WHERE ec.committee_id=ANY($1::text[]) ORDER BY e.name,e.id`,
        [info.scope.committeeIds],
      )
      : [];
    for (const exam of affectedExams) exams.set(exam.id, exam);
    items.push({ target: { id: info.id, label: info.label }, counts: itemCounts });
  }
  return { items, counts, affectedExams: [...exams.values()] };
}

export async function previewDataArchives(
  db: Db,
  kind: DataArchiveKind,
  targetIds: string[],
  actor: SessionUser,
) {
  assertGlobalAdmin(actor);
  if (targetIds.length < 1 || targetIds.length > 50 || new Set(targetIds).size !== targetIds.length) {
    throw new HttpError(400, "invalid_archive_targets");
  }
  return db.tx((tx) => previewDataArchivesInTransaction(tx, kind, targetIds));
}

async function archiveDataInTransaction(
  tx: Queryable,
  kind: DataArchiveKind,
  targetId: string,
  reason: string,
  actor: SessionUser,
) {
  const archiveId = randomUUID();
  const info = await targetInfo(tx, kind, targetId, true);
  const { payload, counts } = await collectPayload(tx, kind, info);
  const plans = tablePlans(kind, info);
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (total === 0) throw new HttpError(409, "nothing_to_archive");

  await preserveCustodyEvidence(tx, archiveId, payload.tables.custody_events ?? []);
  await tx.query(
    `INSERT INTO data_archives(
      id,kind,target_id,target_label,reason,counts,payload,
      created_by,created_by_name,created_by_role
    ) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10)`,
    [
      archiveId, kind, targetId, info.label, reason.trim(), JSON.stringify(counts),
      JSON.stringify(payload), actor.id, actor.display_name, actor.role,
    ],
  );

  await archiveAccountRows(tx, payload.accounts);
  await clearPreservedReferences(tx, kind, info, payload);
  await deleteArchiveSourceRows(tx, plans, payload);

  await tx.query(
    `INSERT INTO admin_audit_log(id,actor_id,actor_role,action,scope,exam_id,committee_id,details)
     VALUES($1,$2,$3,'data_archived','data',$4,$5,$6::jsonb)`,
    [
      randomUUID(), actor.id, actor.role,
      kind === "exam_operations" || kind === "training" ? info.id : null,
      null,
      JSON.stringify({ archive_id: archiveId, kind, target_id: targetId, target_label: info.label, reason: reason.trim(), counts }),
    ],
  );
  await insertArchiveEvent(tx, archiveId, "archived", actor, { kind, targetId, counts, reason: reason.trim() });
  return { archiveId, target: info.label, counts };
}

export async function archiveData(
  db: Db,
  kind: DataArchiveKind,
  targetId: string,
  reason: string,
  actor: SessionUser,
) {
  const { archives } = await archiveDataBatch(db, kind, [targetId], reason, actor);
  return archives[0];
}

export async function archiveDataBatch(
  db: Db,
  kind: DataArchiveKind,
  targetIds: string[],
  reason: string,
  actor: SessionUser,
) {
  assertGlobalAdmin(actor);
  if (reason.trim().length < 3 || reason.trim().length > 500) throw new HttpError(400, "invalid_reason");
  if (targetIds.length < 1 || targetIds.length > 50 || new Set(targetIds).size !== targetIds.length) {
    throw new HttpError(400, "invalid_archive_targets");
  }
  return db.tx(async (tx) => {
    if (kind === "location") {
      const selected = new Set(targetIds);
      for (const targetId of targetIds) {
        const descendants = await tx.query<{ descendant_id: string }>(
          "SELECT descendant_id FROM org_node_closure WHERE ancestor_id=$1",
          [targetId],
        );
        if (descendants.some(({ descendant_id }) => descendant_id !== targetId && selected.has(descendant_id))) {
          throw new HttpError(409, "overlapping_targets");
        }
      }
    }
    const archives = [];
    for (const targetId of targetIds) {
      archives.push(await archiveDataInTransaction(tx, kind, targetId, reason, actor));
    }
    return { archives };
  });
}

function binaryRowsForRestore(table: string, rows: Row[]) {
  if (table !== "images" && table !== "print_artifacts") return rows;
  return rows.map((row) => ({
    ...row,
    data: row.data == null ? null : String(row.data),
  }));
}

async function restoreRows(tx: Queryable, payload: ArchivePayload) {
  for (const table of RESTORE_ORDER) {
    let rows = payload.tables[table] ?? [];
    if (!rows.length) continue;
    if (!ARCHIVABLE_TABLES.has(table)) throw new HttpError(409, "archive_payload_invalid");
    if (table === "custody_events" || table === "manual_entry_events" || table === "sheet_replacements") continue;

    if (table === "org_nodes") {
      const byId = new Map(rows.map((row) => [String(row.id), row]));
      for (const id of payload.nodeOrder) {
        const row = byId.get(id);
        if (!row) continue;
        await tx.query(
          "INSERT INTO org_nodes SELECT * FROM jsonb_populate_record(NULL::org_nodes,$1::jsonb)",
          [JSON.stringify(row)],
        );
      }
      continue;
    }

    if (table === "committees") {
      const examIds = [...new Set(rows.map((row) => String(row.exam_id)).filter(Boolean))];
      const existing = new Set((await tx.query<{ id: string }>(
        "SELECT id FROM exams WHERE id=ANY($1::text[])", [examIds],
      )).map((row) => row.id));
      rows = rows.map((row) => existing.has(String(row.exam_id)) ? row : { ...row, exam_id: null });
    }

    if (table === "exam_committees" || table === "committee_serial_ranges") {
      const examIds = [...new Set(rows.map((row) => String(row.exam_id)))];
      const committeeIds = [...new Set(rows.map((row) => String(row.committee_id)))];
      const existingExams = new Set((await tx.query<{ id: string }>(
        "SELECT id FROM exams WHERE id=ANY($1::text[])", [examIds],
      )).map((row) => row.id));
      const existingCommittees = new Set((await tx.query<{ id: string }>(
        "SELECT id FROM committees WHERE id=ANY($1::text[])", [committeeIds],
      )).map((row) => row.id));
      rows = rows.filter((row) => existingExams.has(String(row.exam_id)) && existingCommittees.has(String(row.committee_id)));
      if (!rows.length) continue;
      if (table === "committee_serial_ranges") {
        for (const row of rows) {
          await tx.query(
            `INSERT INTO committee_serial_ranges(committee_id,exam_id,range_start,range_end,next_sequence,created_at)
             VALUES($1,$2,$3,$4,$5,$6)
             ON CONFLICT (exam_id,committee_id) DO UPDATE SET
               range_start=least(committee_serial_ranges.range_start,EXCLUDED.range_start),
               range_end=greatest(committee_serial_ranges.range_end,EXCLUDED.range_end),
               next_sequence=greatest(committee_serial_ranges.next_sequence,EXCLUDED.next_sequence)`,
            [row.committee_id, row.exam_id, row.range_start, row.range_end, row.next_sequence, row.created_at],
          );
        }
        continue;
      }
      for (const row of rows) {
        await tx.query(
          `INSERT INTO exam_committees(exam_id,committee_id,expected_students,created_at)
           VALUES($1,$2,$3,$4) ON CONFLICT (exam_id,committee_id) DO NOTHING`,
          [row.exam_id, row.committee_id, row.expected_students, row.created_at],
        );
      }
      continue;
    }

    const restoreableRows = binaryRowsForRestore(table, rows);
    await tx.query(
      `INSERT INTO ${table}
       SELECT * FROM jsonb_populate_recordset(NULL::${table},$1::jsonb)`,
      [JSON.stringify(restoreableRows)],
    );
  }
}

async function restorePreservedEventLinks(tx: Queryable, payload: ArchivePayload) {
  for (const row of payload.tables.custody_events ?? []) {
    await tx.query(
      "UPDATE custody_events SET exam_id=$2,sheet_id=$3,committee_id=$4 WHERE id=$1",
      [row.id, row.exam_id, row.sheet_id, row.committee_id],
    );
  }
  for (const row of payload.tables.manual_entry_events ?? []) {
    await tx.query(
      "UPDATE manual_entry_events SET exam_id=$2,sheet_id=$3,committee_id=$4 WHERE id=$1",
      [row.id, row.exam_id, row.sheet_id, row.committee_id],
    );
  }
  for (const row of payload.tables.sheet_replacements ?? []) {
    await tx.query(
      `UPDATE sheet_replacements SET exam_id=$2,old_sheet_id=$3,replacement_sheet_id=$4,committee_id=$5
       WHERE id=$1`,
      [row.id, row.exam_id, row.old_sheet_id, row.replacement_sheet_id, row.committee_id],
    );
  }
}

async function restoreAccounts(tx: Queryable, accounts: ArchivePayload["accounts"]) {
  const credentials: { username: string; password: string }[] = [];
  for (const item of accounts) {
    const current = (await tx.query<Row>("SELECT username FROM users WHERE id=$1", [item.user.id]))[0];
    if (!current || current.username !== item.tombstoneUsername) throw new HttpError(409, "archived_account_changed");
    const collision = (await tx.query(
      "SELECT id FROM users WHERE username=$1 AND id<>$2",
      [item.user.username, item.user.id],
    ))[0];
    if (collision) throw new HttpError(409, "username_in_use");
    const user = item.user;
    if (user.exam_id && !(await tx.query("SELECT id FROM exams WHERE id=$1", [user.exam_id])).length) {
      throw new HttpError(409, "restore_dependencies_missing");
    }
    if (user.committee_id && !(await tx.query("SELECT id FROM committees WHERE id=$1", [user.committee_id])).length) {
      throw new HttpError(409, "restore_dependencies_missing");
    }
    if (user.scope_node_id && !(await tx.query("SELECT id FROM org_nodes WHERE id=$1", [user.scope_node_id])).length) {
      throw new HttpError(409, "restore_dependencies_missing");
    }

    const password = randomBytes(18).toString("base64url");
    await tx.query(
      `UPDATE users SET username=$2,display_name=$3,role=$4,committee_id=$5,exam_id=$6,
         scope_node_id=$7,must_change_password=true,password_hash=$8,
         totp_secret=NULL,totp_enabled=false,totp_enabled_at=NULL,
         totp_recovery_codes='[]'::jsonb
       WHERE id=$1`,
      [
        user.id, user.username, user.display_name, user.role, user.committee_id,
        user.exam_id, user.scope_node_id, hashPassword(password),
      ],
    );
    credentials.push({ username: String(user.username), password });
  }
  return credentials;
}

export async function restoreDataArchive(db: Db, archiveId: string, actor: SessionUser) {
  if (actor.role !== "super_admin") throw new HttpError(403, "forbidden");
  return db.tx(async (tx) => {
    const archive = (await tx.query<Row>(
      "SELECT * FROM data_archives WHERE id=$1 FOR UPDATE",
      [archiveId],
    ))[0];
    if (!archive) throw new HttpError(404, "archive_not_found");
    if (archive.status !== "archived" || !archive.payload) throw new HttpError(409, "archive_not_restorable");

    const payload = archive.payload as ArchivePayload;
    await restoreRows(tx, payload);
    const credentials = await restoreAccounts(tx, payload.accounts ?? []);
    await restorePreservedEventLinks(tx, payload);
    for (const link of payload.usersExamLinks ?? []) {
      await tx.query("UPDATE users SET exam_id=$2 WHERE id=$1", [link.id, link.exam_id]);
    }
    for (const link of payload.committeeExamLinks ?? []) {
      await tx.query("UPDATE committees SET exam_id=$2 WHERE id=$1", [link.id, link.exam_id]);
    }
    for (const ref of payload.preservedReferences?.audit ?? []) {
      await tx.query(
        "UPDATE admin_audit_log SET exam_id=$2,committee_id=$3 WHERE id=$1",
        [ref.id, ref.exam_id, ref.committee_id],
      );
    }
    for (const ref of payload.preservedReferences?.offline ?? []) {
      await tx.query(
        "UPDATE offline_event_log SET exam_id=$2,committee_id=$3 WHERE id=$1",
        [ref.id, ref.exam_id, ref.committee_id],
      );
    }
    await tx.query(
      `UPDATE data_archives SET status='restored',restored_by=$2,restored_by_name=$3,restored_at=now()
       WHERE id=$1`,
      [archiveId, actor.id, actor.display_name],
    );
    await insertArchiveEvent(tx, archiveId, "restored", actor, { kind: archive.kind, target_id: archive.target_id });
    await tx.query(
      `INSERT INTO admin_audit_log(id,actor_id,actor_role,action,scope,details)
       VALUES($1,$2,$3,'data_restored','data',$4::jsonb)`,
      [randomUUID(), actor.id, actor.role, JSON.stringify({ archive_id: archiveId, target_id: archive.target_id })],
    );
    return { archiveId, credentials };
  });
}

export async function purgeDataArchive(db: Db, archiveId: string, actor: SessionUser) {
  if (actor.role !== "super_admin") throw new HttpError(403, "forbidden");
  return db.tx(async (tx) => {
    const archive = (await tx.query<Row>(
      "SELECT id,kind,target_id,status,payload FROM data_archives WHERE id=$1 FOR UPDATE",
      [archiveId],
    ))[0];
    if (!archive) throw new HttpError(404, "archive_not_found");
    if (archive.status === "purged" || !archive.payload) throw new HttpError(409, "archive_already_purged");
    if (archive.status !== "archived") throw new HttpError(409, "archive_not_purgeable");
    const payload = archive.payload as ArchivePayload;
    await insertArchiveEvent(tx, archiveId, "purged", actor, {
      kind: archive.kind,
      target_id: archive.target_id,
      anonymized_accounts: payload.accounts?.length ?? 0,
    });
    await tx.query(
      `INSERT INTO admin_audit_log(id,actor_id,actor_role,action,scope,details)
       VALUES($1,$2,$3,'data_archive_purged','data',$4::jsonb)`,
      [randomUUID(), actor.id, actor.role, JSON.stringify({
        archive_id: archiveId,
        target_id: archive.target_id,
        anonymized_accounts: payload.accounts?.length ?? 0,
      })],
    );
    const deleted = await tx.query<{ id: string }>(
      "DELETE FROM data_archives WHERE id=$1 RETURNING id",
      [archiveId],
    );
    if (!deleted.length) throw new HttpError(503, "archive_purge_policy_missing");
    return { archiveId, status: "purged" };
  });
}

export async function listDataTargets(
  db: Queryable,
  target: string,
  search: string,
  page: number,
  pageSize: number,
) {
  const offset = (page - 1) * pageSize;
  const term = `%${search.trim()}%`;
  const like = (column: string) => `(${column} ILIKE $1 OR ${column} ILIKE $2)`;
  const params = [term, term, pageSize, offset];
  if (target === "exams") {
    return db.query<Row>(
      `SELECT e.id,e.name,e.created_at,
         count(DISTINCT ec.committee_id)::int AS committee_count,
         count(DISTINCT s.id)::int AS sheet_count
       FROM exams e LEFT JOIN exam_committees ec ON ec.exam_id=e.id
       LEFT JOIN sheets s ON s.exam_id=e.id
       WHERE ${like("e.name")} OR e.id ILIKE $1
       GROUP BY e.id ORDER BY e.created_at DESC,e.id
       LIMIT $3 OFFSET $4`,
      params,
    );
  }
  if (target === "users") {
    return db.query<Row>(
      `SELECT id,username,display_name,role FROM users
       WHERE role NOT IN ('admin','super_admin','governorate_admin','directorate_admin','venue_admin')
         AND left(username,9) <> 'archived_'
         AND (${like("username")} OR display_name ILIKE $1 OR id ILIKE $1)
       ORDER BY display_name,id LIMIT $3 OFFSET $4`,
      params,
    );
  }
  if (target === "committees") {
    return db.query<Row>(
      `SELECT c.id,c.name,c.serial_code,n.name AS location_name,
         count(DISTINCT s.id)::int AS sheet_count
       FROM committees c JOIN org_nodes n ON n.id=c.org_node_id
       LEFT JOIN sheets s ON s.committee_id=c.id
       WHERE c.name ILIKE $1 OR c.name ILIKE $2 OR c.id ILIKE $1 OR c.serial_code ILIKE $1 OR n.name ILIKE $1
       GROUP BY c.id,n.name ORDER BY n.name,c.name,c.id LIMIT $3 OFFSET $4`,
      params,
    );
  }
  if (target === "locations") {
    return db.query<Row>(
      `SELECT n.id,n.name,n.node_type,n.parent_id,
         ARRAY(SELECT path.ancestor_id FROM org_node_closure path WHERE path.descendant_id=n.id) AS ancestor_ids
       FROM org_nodes n
       WHERE n.node_type NOT IN ('ministry','committee')
         AND (n.name ILIKE $1 OR n.name ILIKE $2 OR n.id ILIKE $1)
       ORDER BY n.node_type,n.name,n.id LIMIT $3 OFFSET $4`,
      params,
    );
  }
  throw new HttpError(400, "invalid_target_type");
}

export async function listDataArchives(db: Queryable, page: number, pageSize: number, search = "") {
  const offset = (page - 1) * pageSize;
  const term = search.trim();
  const pattern = `%${term}%`;
  const archives = await db.query<Row>(
    `SELECT id,kind,target_id,target_label,status,reason,counts,
       created_by_name,created_by_role,created_at,restored_by_name,restored_at,
       purged_by_name,purged_at
     FROM data_archives
     WHERE status <> 'purged'
       AND ($1='' OR target_label ILIKE $2 OR target_id ILIKE $2 OR id ILIKE $2 OR reason ILIKE $2)
     ORDER BY created_at DESC,id LIMIT $3 OFFSET $4`,
    [term, pattern, pageSize, offset],
  );
  const total = (await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM data_archives
     WHERE status <> 'purged'
       AND ($1='' OR target_label ILIKE $2 OR target_id ILIKE $2 OR id ILIKE $2 OR reason ILIKE $2)`,
    [term, pattern],
  ))[0]?.count ?? 0;
  return { archives, total };
}
