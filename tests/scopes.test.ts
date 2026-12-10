import { describe, expect, it } from "vitest";
import { createMemoryDb, type Queryable } from "@/server/db";
import type { SessionUser } from "@/server/auth";
import { canAccessExam } from "@/server/scopes";

const asUser = <T>(db: Awaited<ReturnType<typeof createMemoryDb>>, user: SessionUser, run: (tx: Queryable) => Promise<T>) =>
  db.tx(async (tx) => {
    await tx.query("SET LOCAL ROLE amana_scope_test");
    await tx.query(
      `SELECT set_config('amana.user_id',$1,true), set_config('amana.role',$2,true),
              set_config('amana.scope_node_id',$3,true), set_config('amana.system','',true)`,
      [user.id, user.role, user.scope_node_id],
    );
    return run(tx);
  });

const asReceipt = <T>(db: Awaited<ReturnType<typeof createMemoryDb>>, token: string, run: (tx: Queryable) => Promise<T>) =>
  db.tx(async (tx) => {
    await tx.query("SET LOCAL ROLE amana_scope_test");
    await tx.query(
      `SELECT set_config('amana.user_id','',true), set_config('amana.role','',true),
              set_config('amana.scope_node_id','',true), set_config('amana.system','',true),
              set_config('amana.receipt_token',$1,true)`,
      [token],
    );
    return run(tx);
  });

describe("organization row-level security", () => {
  it("allows a governorate admin to create a committee venue only inside their governorate", async () => {
    const db = await createMemoryDb();
    await db.exec("CREATE ROLE amana_scope_test NOLOGIN");
    await db.exec("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO amana_scope_test");
    await db.exec("GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO amana_scope_test");
    const governorateAdmin: SessionUser = {
      id: "venue-gov-admin", username: "venue-gov-admin", display_name: "Governorate admin",
      role: "governorate_admin", committee_id: null, exam_id: null,
      scope_node_id: "org-eg-gov-cairo", must_change_password: false,
    };

    await asUser(db, governorateAdmin, async (tx) => {
      await tx.query(
        "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('venue-city-cairo','مدينة اختبار','city','org-eg-gov-cairo')",
      );
      await tx.query(
        "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('venue-cairo','مقر اختبار','exam_venue','venue-city-cairo')",
      );
    });

    const path = await db.query(
      "SELECT ancestor_id FROM org_node_closure WHERE descendant_id='venue-cairo' ORDER BY ancestor_id",
    );
    expect(path.map((row) => row.ancestor_id)).toContain("org-eg-gov-cairo");
    await expect(asUser(db, governorateAdmin, (tx) => tx.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('venue-outside','مقر خارج النطاق','exam_venue','org-eg-gov-giza')",
    ))).rejects.toThrow();
    await expect(asUser(db, governorateAdmin, (tx) => tx.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('unrequested-gov','محافظة أخرى','governorate','org-ministry-eg')",
    ))).rejects.toThrow();
  });

  it("allows regional roles to build a city-to-committee hierarchy only inside their scope", async () => {
    const db = await createMemoryDb();
    await db.exec("CREATE ROLE amana_scope_test NOLOGIN");
    await db.exec("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO amana_scope_test");
    await db.exec("GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO amana_scope_test");

    const governorateAdmin: SessionUser = {
      id: "city-gov-admin", username: "city-gov-admin", display_name: "Governorate admin", role: "governorate_admin",
      committee_id: null, exam_id: null, scope_node_id: "org-eg-gov-cairo", must_change_password: false,
    };
    const cityId = "test-city-cairo";
    const directorateId = "test-directorate-cairo";
    const venueId = "test-venue-cairo";
    const committeeNodeId = "test-committee-cairo";
    const cityCommitteeNodeId = "test-city-committee-cairo";

    await asUser(db, governorateAdmin, async (tx) => {
      await tx.query(
        "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES($1,'مدينة الاختبار','city','org-eg-gov-cairo')",
        [cityId],
      );
      await tx.query(
        "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES($1,'لجنة المدينة','committee',$2)",
        [cityCommitteeNodeId, cityId],
      );
      await tx.query(
        "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES($1,'إدارة الاختبار','education_directorate',$2)",
        [directorateId, cityId],
      );
    });

    await expect(asUser(db, governorateAdmin, (tx) => tx.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('outside-city','مدينة خارج النطاق','city','org-eg-gov-giza')",
    ))).rejects.toThrow();
    await expect(asUser(db, governorateAdmin, (tx) => tx.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('invalid-directorate','إدارة في مستوى خاطئ','education_directorate','org-eg-gov-cairo')",
    ))).rejects.toThrow("invalid_parent");
    await expect(asUser(db, governorateAdmin, (tx) => tx.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('invalid-committee','لجنة في مستوى خاطئ','committee','org-eg-gov-cairo')",
    ))).rejects.toThrow("invalid_parent");

    const directorateAdmin: SessionUser = {
      ...governorateAdmin, id: "city-dir-admin", role: "directorate_admin", scope_node_id: directorateId,
    };
    await asUser(db, directorateAdmin, (tx) => tx.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES($1,'مقر الاختبار','exam_venue',$2)",
      [venueId, directorateId],
    ));

    const venueAdmin: SessionUser = {
      ...directorateAdmin, id: "city-venue-admin", role: "venue_admin", scope_node_id: venueId,
    };
    await asUser(db, venueAdmin, (tx) => tx.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES($1,'لجنة الاختبار','committee',$2)",
      [committeeNodeId, venueId],
    ));

    const path = await db.query<{ ancestor_id: string; depth: number }>(
      "SELECT ancestor_id,depth FROM org_node_closure WHERE descendant_id=$1",
      [committeeNodeId],
    );
    expect(path).toContainEqual({ ancestor_id: cityId, depth: 3 });
    expect(path).toContainEqual({ ancestor_id: "org-eg-gov-cairo", depth: 4 });
    const cityCommitteePath = await db.query<{ ancestor_id: string; depth: number }>(
      "SELECT ancestor_id,depth FROM org_node_closure WHERE descendant_id=$1",
      [cityCommitteeNodeId],
    );
    expect(cityCommitteePath).toContainEqual({ ancestor_id: cityId, depth: 1 });
    expect(cityCommitteePath).toContainEqual({ ancestor_id: "org-eg-gov-cairo", depth: 2 });
  });

  it("limits committee users to their own committee and gives regional admins their subtree", async () => {
    const db = await createMemoryDb();
    await db.exec("CREATE ROLE amana_scope_test NOLOGIN");
    await db.exec("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO amana_scope_test");
    await db.exec("GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO amana_scope_test");
    await db.tx(async (tx) => {
      await tx.query("INSERT INTO exams(id,name) VALUES ('exam-scope-test','Scope test')");
      await tx.query(
        "INSERT INTO exam_venue_assignments(exam_id,venue_node_id) VALUES ('exam-scope-test','org-legacy-venue')",
      );
      for (const [committeeId, nodeId] of [["scope-c1", "org-scope-c1"], ["scope-c2", "org-scope-c2"]]) {
        await tx.query(
          "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES($1,$2,'committee','org-legacy-venue')",
          [nodeId, committeeId],
        );
        await tx.query(
          "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES($1,'exam-scope-test',$1,$2)",
          [committeeId, nodeId],
        );
      }
      await tx.query(
        "INSERT INTO sheet_layouts(id,exam_id,subject,question_count,choice_style) VALUES ('layout-scope-test','exam-scope-test','Math',10,'latin')",
      );
      await tx.query(
        `INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id)
         VALUES ('sheet-scope-1','scope-1','exam-scope-test','layout-scope-test','scope-c1'),
                ('sheet-scope-2','scope-2','exam-scope-test','layout-scope-test','scope-c2')`,
      );
      await tx.query(
        `INSERT INTO receipts(sheet_id,token,committee_id,scope_node_id)
         VALUES ('sheet-scope-2','receipt-scope-token','scope-c2','org-scope-c2')`,
      );
      await tx.query(
        `INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id,exam_id)
         VALUES ('scope-observer','scope-observer','hash','Observer','observer','org-scope-c1','exam-scope-test'),
                ('scope-venue','scope-venue','hash','Venue admin','venue_admin','org-legacy-venue')`,
      );
      await tx.query(
        `INSERT INTO user_committee_assignments(user_id,committee_id,scope_node_id)
         VALUES ('scope-observer','scope-c1','org-scope-c1')`,
      );
      await tx.query("INSERT INTO exams(id,name) VALUES ('exam-scope-test-2','Second scope test')");
    });

    const observer: SessionUser = {
      id: "scope-observer", username: "scope-observer", display_name: "Observer", role: "observer",
      committee_id: "scope-c1", exam_id: "exam-scope-test", scope_node_id: "org-ministry-eg", must_change_password: false,
    };
    const venueAdmin: SessionUser = {
      id: "scope-venue", username: "scope-venue", display_name: "Venue admin", role: "venue_admin",
      committee_id: null, exam_id: null, scope_node_id: "org-legacy-venue", must_change_password: false,
    };

    const observerResult = await asUser(db, observer, async (tx) => ({
      sheets: await tx.query("SELECT id FROM sheets WHERE exam_id='exam-scope-test'"),
      layouts: await tx.query("SELECT id FROM sheet_layouts WHERE exam_id='exam-scope-test'"),
      serialRanges: await tx.query("SELECT committee_id FROM committee_serial_ranges"),
      distributionEvents: await tx.query("SELECT id FROM committee_distribution_events"),
      examCommittees: await tx.query("SELECT exam_id,committee_id FROM exam_committees ORDER BY exam_id,committee_id"),
      receipts: await tx.query(
        `INSERT INTO receipts(sheet_id,token,committee_id,scope_node_id)
         SELECT s.id,'observer-receipt-token',c.id,c.org_node_id
         FROM sheets s JOIN committees c ON c.id=s.committee_id
         WHERE s.id='sheet-scope-1'
         RETURNING token`,
      ),
      layoutUpdates: await tx.query(
        "UPDATE sheet_layouts SET answer_key='AAAAAAAAAA' WHERE id='layout-scope-test' RETURNING id",
      ),
      nodes: await tx.query("SELECT id FROM org_nodes ORDER BY id"),
      paths: await tx.query("SELECT ancestor_id, descendant_id FROM org_node_closure"),
      canAccessExam: await canAccessExam(tx, observer, "exam-scope-test"),
    }));
    expect(observerResult.sheets.map((row) => row.id)).toEqual(["sheet-scope-1"]);
    expect(observerResult.layouts).toHaveLength(1);
    expect(observerResult.serialRanges).toHaveLength(0);
    expect(observerResult.distributionEvents).toHaveLength(0);
    expect(observerResult.examCommittees).toEqual([{ exam_id: "exam-scope-test", committee_id: "scope-c1" }]);
    expect(observerResult.receipts).toEqual([{ token: "observer-receipt-token" }]);
    expect(observerResult.layoutUpdates).toHaveLength(0);
    expect(observerResult.nodes.map((row) => row.id)).not.toContain("org-scope-c2");
    expect(observerResult.paths.some((row) => row.descendant_id === "org-scope-c2")).toBe(false);
    expect(observerResult.canAccessExam).toBe(true);
    await expect(asUser(db, observer, async (tx) => {
      await tx.query(
        `INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id)
         VALUES ('observer-forbidden-sheet','scope-forbidden','exam-scope-test','layout-scope-test','scope-c2')`,
      );
      return true;
    })).rejects.toThrow();

    const venueResult = await asUser(db, venueAdmin, async (tx) => ({
      sheets: await tx.query("SELECT id FROM sheets WHERE exam_id='exam-scope-test'"),
      serialRanges: await tx.query("SELECT committee_id FROM committee_serial_ranges WHERE exam_id='exam-scope-test' ORDER BY committee_id"),
      distributionEvents: await tx.query(
        `INSERT INTO committee_distribution_events(id,request_id,exam_id,committee_id,quantity,distributed_by)
         VALUES('scope-distribution','scope-distribution-request','exam-scope-test','scope-c1',1,'scope-venue')
         RETURNING committee_id`,
      ),
      canAccessExam: await canAccessExam(tx, venueAdmin, "exam-scope-test"),
    }));
    expect(venueResult.sheets).toHaveLength(2);
    expect(venueResult.serialRanges).toEqual([{ committee_id: "scope-c1" }, { committee_id: "scope-c2" }]);
    expect(venueResult.distributionEvents).toEqual([{ committee_id: "scope-c1" }]);
    expect(venueResult.canAccessExam).toBe(true);
    await expect(asUser(db, observer, (tx) => canAccessExam(tx, observer, "exam-scope-test-2"))).resolves.toBe(false);

    const receiptResult = await asReceipt(db, "receipt-scope-token", (tx) =>
      tx.query(
        `SELECT r.token, e.name AS exam_name, c.name AS committee_name
         FROM receipts r
         JOIN sheets s ON s.id=r.sheet_id
         JOIN exams e ON e.id=s.exam_id
         JOIN committees c ON c.id=s.committee_id
         WHERE r.token='receipt-scope-token'`,
      ),
    );
    expect(receiptResult).toEqual([{
      token: "receipt-scope-token", exam_name: "Scope test", committee_name: "scope-c2",
    }]);
  });
});
