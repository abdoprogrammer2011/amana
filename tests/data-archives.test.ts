import { describe, expect, it } from "vitest";
import { checkPassword, hashPassword, type SessionUser } from "@/server/auth";
import { createMemoryDb, type Db, type Queryable, type Row } from "@/server/db";
import { setDatabasePrincipal, withDatabaseContext } from "@/server/db-context";
import {
  archiveData,
  archiveDataBatch,
  listDataTargets,
  listDataArchives,
  purgeDataArchive,
  restoreDataArchive,
} from "@/server/data-archives";

const root = "org-ministry-eg";
const admin: SessionUser = {
  id: "archive-admin", username: "archive-admin", display_name: "Archive admin", role: "admin",
  committee_id: null, exam_id: null, scope_node_id: root, must_change_password: false,
};
const superAdmin: SessionUser = {
  ...admin, id: "archive-super-admin", username: "archive-super-admin",
  display_name: "Platform admin", role: "super_admin",
};

async function asActor<T>(db: Db, actor: SessionUser, run: () => Promise<T>) {
  return withDatabaseContext(async () => {
    setDatabasePrincipal({ userId: actor.id, role: actor.role, scopeNodeId: actor.scope_node_id });
    return run();
  });
}

async function createFixture() {
  const db = await createMemoryDb();
  await db.query(
    `INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id)
     VALUES($1,$2,$3,$4,$5,$6),($7,$8,$9,$10,$11,$6)`,
    [
      admin.id, admin.username, hashPassword("admin-password"), admin.display_name, admin.role, root,
      superAdmin.id, superAdmin.username, hashPassword("super-password"), superAdmin.display_name, superAdmin.role,
    ],
  );
  await db.query("INSERT INTO exams(id,name) VALUES('archive-exam','امتحان الأرشفة')");
  await db.query(
    `INSERT INTO org_nodes(id,name,node_type,parent_id)
     VALUES('archive-committee-node','لجنة الأرشفة','committee','org-legacy-venue')`,
  );
  await db.query(
    `INSERT INTO committees(id,exam_id,name,expected_students,org_node_id)
     VALUES('archive-committee','archive-exam','لجنة تجريبية',20,'archive-committee-node')`,
  );
  await db.query(
    `INSERT INTO sheet_layouts(id,exam_id,subject,question_count,choice_style)
     VALUES('archive-layout','archive-exam','رياضيات',10,'arabic')`,
  );
  await db.query(
    `INSERT INTO sheets(id,serial,exam_id,committee_id,layout_id)
     VALUES('archive-sheet','001-00001-0001-1','archive-exam','archive-committee','archive-layout')`,
  );
  await db.query(
    `INSERT INTO custody_events(id,exam_id,sheet_id,stage,actor_id,committee_id,ts,payload,prev_hash,hash)
     VALUES('archive-custody','archive-exam','archive-sheet','bound',$1,'archive-committee',
       '2026-01-01T00:00:00.000Z','{}'::jsonb,'root-hash','event-hash')`,
    [admin.id],
  );
  return db;
}

describe("admin data archives", () => {
  it("archives exam operations while preserving custody evidence and purges only the restore copy", async () => {
    const db = await createFixture();
    await db.query("INSERT INTO exams(id,name) VALUES('archive-empty-exam','امتحان بلا بيانات تشغيلية')");
    await expect(asActor(db, admin, () =>
      archiveDataBatch(db, "exam_operations", ["archive-exam", "archive-empty-exam"], "أرشفة جماعية", admin),
    )).rejects.toMatchObject({ status: 409, message: "nothing_to_archive" });
    expect(await db.query("SELECT id FROM sheets WHERE id='archive-sheet'")).toHaveLength(1);
    expect(await db.query("SELECT id FROM data_archives")).toHaveLength(0);

    const result = await asActor(db, admin, () =>
      archiveData(db, "exam_operations", "archive-exam", "بيانات اختبار", admin),
    );

    expect(await db.query("SELECT id FROM sheets WHERE id='archive-sheet'")).toHaveLength(0);
    expect(await db.query<{ id: string; sheet_id: string | null }>(
      "SELECT id,sheet_id FROM custody_events WHERE id='archive-custody'",
    )).toEqual([{ id: "archive-custody", sheet_id: null }]);
    expect(await db.query("SELECT event_id FROM data_archive_evidence WHERE archive_id=$1", [result.archiveId])).toHaveLength(1);

    const restored = await asActor(db, superAdmin, () => restoreDataArchive(db, result.archiveId, superAdmin));
    expect(restored.credentials).toEqual([]);
    expect(await db.query("SELECT id FROM sheets WHERE id='archive-sheet'")).toHaveLength(1);
    expect(await db.query<{ sheet_id: string }>(
      "SELECT sheet_id FROM custody_events WHERE id='archive-custody'",
    )).toEqual([{ sheet_id: "archive-sheet" }]);
    expect(await db.query<{ status: string }>(
      "SELECT status FROM data_archives WHERE id=$1",
      [result.archiveId],
    )).toEqual([{ status: "restored" }]);
    expect(await db.query("SELECT event_type FROM data_archive_events WHERE archive_id=$1", [result.archiveId])).toHaveLength(2);

    await expect(asActor(db, superAdmin, () => purgeDataArchive(db, result.archiveId, superAdmin)))
      .rejects.toMatchObject({ status: 409, message: "archive_not_purgeable" });

    const purgeResult = await asActor(db, admin, () =>
      archiveData(db, "exam_operations", "archive-exam", "حذف نهائي", admin),
    );
    await asActor(db, superAdmin, () => purgeDataArchive(db, purgeResult.archiveId, superAdmin));
    expect(await db.query("SELECT id FROM data_archives WHERE id=$1", [purgeResult.archiveId])).toHaveLength(0);
    expect(await db.query("SELECT event_id FROM data_archive_evidence WHERE archive_id=$1", [purgeResult.archiveId]))
      .toHaveLength(1);
    const purgeEvents = await db.query<{ event_type: string }>(
      "SELECT event_type FROM data_archive_events WHERE archive_id=$1",
      [purgeResult.archiveId],
    );
    expect(purgeEvents.map(({ event_type }) => event_type).sort()).toEqual(["archived", "purged"]);
    expect(await db.query("SELECT id FROM exams WHERE id='archive-exam'")).toHaveLength(1);
    expect(await db.query("SELECT id FROM custody_events WHERE id='archive-custody'")).toHaveLength(1);

    const wholeExam = await asActor(db, admin, () =>
      archiveData(db, "whole_exam", "archive-empty-exam", "حذف امتحان تجريبي", admin),
    );
    expect(await db.query("SELECT id FROM exams WHERE id='archive-empty-exam'")).toHaveLength(0);
    await asActor(db, superAdmin, () => purgeDataArchive(db, wholeExam.archiveId, superAdmin));
    expect(await db.query("SELECT id FROM data_archives WHERE id=$1", [wholeExam.archiveId])).toHaveLength(0);
    expect(await db.query("SELECT id FROM exams WHERE id='archive-empty-exam'")).toHaveLength(0);

    const policyTestArchive = await asActor(db, admin, () =>
      archiveData(db, "whole_exam", "archive-exam", "اختبار رفض الحذف", admin),
    );
    const transaction = db.tx.bind(db);
    db.tx = <T>(run: (tx: Queryable) => Promise<T>) =>
      transaction((tx) => run({
        query: <R extends Row = Row>(sql: string, params?: unknown[]) =>
          sql.startsWith("DELETE FROM data_archives")
            ? Promise.resolve([] as R[])
            : tx.query<R>(sql, params),
      }));

    await expect(asActor(db, superAdmin, () => purgeDataArchive(db, policyTestArchive.archiveId, superAdmin)))
      .rejects.toMatchObject({ status: 503, message: "archive_purge_policy_missing" });
    expect(await db.query("SELECT id,payload FROM data_archives WHERE id=$1", [policyTestArchive.archiveId])).toHaveLength(1);
    expect(await db.query(
      "SELECT id FROM data_archive_events WHERE archive_id=$1 AND event_type='purged'",
      [policyTestArchive.archiveId],
    )).toHaveLength(0);
  });

  it("keeps archive contents and restore actions unavailable to ordinary admins", async () => {
    const db = await createFixture();
    await expect(asActor(db, admin, () =>
      archiveData(db, "training", "archive-exam", "تنظيف التدريب", admin),
    )).rejects.toMatchObject({ status: 409, message: "nothing_to_archive" });
    await expect(asActor(db, admin, () => listDataArchives(db, 1, 20))).resolves.toEqual({ archives: [], total: 0 });
    await expect(asActor(db, admin, () => restoreDataArchive(db, "missing", admin))).rejects.toMatchObject({ status: 403 });
    const locations = await asActor(db, admin, () => listDataTargets(db, "locations", "", 1, 40));
    expect(locations.some((location) => location.id === "archive-committee-node")).toBe(false);
  });

  it("restores user credentials safely and archives shared committee and exam data", async () => {
    const db = await createFixture();
    const oldHash = hashPassword("old-password");
    await db.query(
      `INSERT INTO users(id,username,password_hash,display_name,role,committee_id,exam_id,scope_node_id)
       VALUES('archive-observer','observer-name',$1,'ملاحظ اللجنة','observer',
         'archive-committee','archive-exam','archive-committee-node')`,
      [oldHash],
    );
    await db.query(
      `INSERT INTO user_committee_assignments(user_id,committee_id,assigned_by,scope_node_id)
       VALUES('archive-observer','archive-committee',$1,'archive-committee-node')`,
      [admin.id],
    );

    const result = await asActor(db, admin, () =>
      archiveData(db, "user_account", "archive-observer", "إيقاف الحساب", admin),
    );
    const archivedUser = (await db.query<{ username: string; password_hash: string }>(
      "SELECT username,password_hash FROM users WHERE id='archive-observer'",
    ))[0];
    expect(archivedUser.username).toMatch(/^archived_/);
    expect(archivedUser.password_hash).not.toBe(oldHash);
    expect(await db.query("SELECT user_id FROM user_committee_assignments WHERE user_id='archive-observer'")).toHaveLength(0);
    const visibleUsers = await asActor(db, admin, () => listDataTargets(db, "users", "", 1, 100));
    expect(visibleUsers.some((item) => item.id === "archive-observer")).toBe(false);

    const archive = (await asActor(db, superAdmin, () =>
      db.query<{ payload: { accounts: { user: Record<string, unknown> }[] } }>(
        "SELECT payload FROM data_archives WHERE id=$1",
        [result.archiveId],
      ),
    ))[0];
    expect(JSON.stringify(archive.payload)).not.toContain(oldHash);

    const restored = await asActor(db, superAdmin, () => restoreDataArchive(db, result.archiveId, superAdmin));
    expect(restored.credentials).toHaveLength(1);
    const user = (await db.query<{ username: string; password_hash: string; must_change_password: boolean }>(
      "SELECT username,password_hash,must_change_password FROM users WHERE id='archive-observer'",
    ))[0];
    expect(user.username).toBe("observer-name");
    expect(user.must_change_password).toBe(true);
    expect(user.password_hash).not.toBe(oldHash);
    expect(checkPassword(restored.credentials[0].password, user.password_hash)).toBe(true);
    expect(await db.query("SELECT user_id FROM user_committee_assignments WHERE user_id='archive-observer'")).toHaveLength(1);

    await db.query("INSERT INTO exams(id,name) VALUES('archive-exam-2','امتحان ثان')");
    const committeeArchive = await asActor(db, admin, () =>
      archiveData(db, "committee", "archive-committee", "نقل اللجنة", admin),
    );

    expect(await db.query("SELECT id FROM committees WHERE id='archive-committee'")).toHaveLength(0);
    expect(await db.query("SELECT id FROM exams WHERE id='archive-exam'")).toHaveLength(1);
    expect(await db.query("SELECT id FROM sheets WHERE id='archive-sheet'")).toHaveLength(0);
    expect(await db.query("SELECT id FROM org_nodes WHERE id='archive-committee-node'")).toHaveLength(0);

    await asActor(db, superAdmin, () => restoreDataArchive(db, committeeArchive.archiveId, superAdmin));
    expect(await db.query("SELECT id FROM committees WHERE id='archive-committee'")).toHaveLength(1);
    expect(await db.query("SELECT exam_id FROM exam_committees WHERE committee_id='archive-committee' ORDER BY exam_id"))
      .toEqual([{ exam_id: "archive-exam" }, { exam_id: "archive-exam-2" }]);
    expect(await db.query("SELECT id FROM sheets WHERE id='archive-sheet'")).toHaveLength(1);
    expect(await db.query("SELECT sheet_id FROM custody_events WHERE id='archive-custody'"))
      .toEqual([{ sheet_id: "archive-sheet" }]);

    const fullExam = await asActor(db, admin, () =>
      archiveData(db, "whole_exam", "archive-exam", "انتهاء الامتحان", admin),
    );
    expect(await db.query("SELECT id FROM exams WHERE id='archive-exam'")).toHaveLength(0);
    expect(await db.query("SELECT exam_id,sheet_id FROM custody_events WHERE id='archive-custody'"))
      .toEqual([{ exam_id: null, sheet_id: null }]);
    expect(await db.query("SELECT exam_id FROM committees WHERE id='archive-committee'"))
      .toEqual([{ exam_id: null }]);

    await asActor(db, superAdmin, () => restoreDataArchive(db, fullExam.archiveId, superAdmin));
    expect(await db.query("SELECT id FROM exams WHERE id='archive-exam'")).toHaveLength(1);
    expect(await db.query("SELECT exam_id FROM committees WHERE id='archive-committee'"))
      .toEqual([{ exam_id: "archive-exam" }]);
    expect(await db.query("SELECT id FROM sheets WHERE id='archive-sheet'")).toHaveLength(1);
    expect(await db.query("SELECT exam_id,sheet_id FROM custody_events WHERE id='archive-custody'"))
      .toEqual([{ exam_id: "archive-exam", sheet_id: "archive-sheet" }]);

    await db.query(
      `INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id)
       VALUES('archive-venue-admin','venue-admin',$1,'مدير المقر','venue_admin','org-legacy-venue')`,
      [hashPassword("venue-password")],
    );
    const locationArchive = await asActor(db, admin, () =>
      archiveData(db, "location", "org-legacy-venue", "حذف الموقع وبياناته", admin),
    );
    expect(await db.query("SELECT id FROM committees WHERE id='archive-committee'")).toHaveLength(0);
    expect((await db.query<{ username: string }>(
      "SELECT username FROM users WHERE id='archive-venue-admin'",
    ))[0].username).toMatch(/^archived_/);

    await asActor(db, superAdmin, () => purgeDataArchive(db, locationArchive.archiveId, superAdmin));
    expect(await db.query("SELECT id FROM data_archives WHERE id=$1", [locationArchive.archiveId])).toHaveLength(0);
    const usersAfterPurge = await asActor(db, admin, () => listDataTargets(db, "users", "", 1, 100));
    expect(usersAfterPurge.some((item) => item.id === "archive-venue-admin" || item.id === "archive-observer"))
      .toBe(false);
  });
});
