import { describe, expect, it } from "vitest";
import { createMemoryDb } from "@/server/db";
import { generateKeypair } from "@/lib/crypto/server-keys";
import { issueReplacement } from "@/server/replacements";
import type { SessionUser } from "@/server/auth";

describe("lost/damaged sheet replacement chain", () => {
  it("voids the old sheet, links an allocated replacement, and copies an existing binding", async () => {
    const keys = generateKeypair();
    process.env.AMANA_SIGNING_KEYS = JSON.stringify([{ id: "k_replacement_test", seedB64: keys.seedB64 }]);
    process.env.AMANA_ACTIVE_KEY_ID = "k_replacement_test";
    process.env.NEXT_PUBLIC_AMANA_PUBLIC_KEYS = JSON.stringify({ k_replacement_test: keys.publicKeyB64u });

    const db = await createMemoryDb();
    await db.query("INSERT INTO exams(id,name) VALUES('replacement-exam','Replacement exam')");
    await db.query(
      "INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id,committee_id) VALUES('replacement-admin','replacement-admin','hash','Replacement admin','admin','org-ministry-eg',NULL)",
    );
    await db.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('replacement-node','Replacement committee','committee','org-legacy-venue')",
    );
    await db.query(
      "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES('replacement-committee','replacement-exam','Committee','replacement-node')",
    );
    await db.query(
      "INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id,committee_id) VALUES('replacement-observer','replacement-observer','hash','Replacement observer','observer','org-legacy-venue','replacement-committee')",
    );
    await db.query(
      "INSERT INTO sheet_layouts(id,exam_id,subject,question_count,choice_style,essay_count,essay_lines) VALUES('replacement-layout','replacement-exam','Math',10,'latin',0,5)",
    );
    await db.query(
      "INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id,status) VALUES('old-sheet','OLD-001','replacement-exam','replacement-layout','replacement-committee','bound')",
    );
    await db.query(
      "INSERT INTO bindings(id,sheet_id,student_code,student_name_enc,committee_id,observer_id,client_id) VALUES('old-binding','old-sheet','20259999','encrypted','replacement-committee','replacement-observer','old-client')",
    );

    const admin: SessionUser = {
      id: "replacement-admin",
      username: "replacement-admin",
      display_name: "Replacement admin",
      role: "admin",
      committee_id: null,
      exam_id: "replacement-exam",
      scope_node_id: "org-ministry-eg",
      must_change_password: false,
    };
    const result = await db.tx((tx) => issueReplacement(tx, admin, {
      oldSerial: "OLD-001",
      reason: "damaged",
      reasonNote: "الورقة ممزقة ولا يمكن قراءتها",
    }));

    expect(result.oldSerial).toBe("OLD-001");
    expect(result.replacementSerial).toBeTruthy();
    expect(result.pdf.length).toBeGreaterThan(100);
    const old = (await db.query("SELECT status,voided_at,void_reason FROM sheets WHERE serial='OLD-001'"))[0];
    expect(old.status).toBe("voided");
    expect(old.void_reason).toBe("damaged");
    expect(old.voided_at).not.toBeNull();
    const replacement = (await db.query(
      "SELECT id,status FROM sheets WHERE serial=$1",
      [result.replacementSerial],
    ))[0];
    expect(replacement.status).toBe("bound");
    expect((await db.query(
      "SELECT student_code FROM bindings WHERE sheet_id=$1",
      [replacement.id],
    ))[0].student_code).toBe("20259999");
    expect((await db.query(
      "SELECT reason,old_sheet_id,replacement_sheet_id FROM sheet_replacements",
    ))[0]).toMatchObject({
      reason: "damaged",
      old_sheet_id: "old-sheet",
      replacement_sheet_id: replacement.id,
    });
  });

  it("cannot void the same sheet twice", async () => {
    const db = await createMemoryDb();
    await db.query("INSERT INTO exams(id,name) VALUES('replacement-exam-2','Replacement exam 2')");
    await db.query(
      "INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id) VALUES('replacement-admin-2','replacement-admin-2','hash','Admin','admin','org-ministry-eg')",
    );
    await db.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('replacement-node-2','Committee','committee','org-legacy-venue')",
    );
    await db.query(
      "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES('replacement-committee-2','replacement-exam-2','Committee','replacement-node-2')",
    );
    await db.query(
      "INSERT INTO sheet_layouts(id,exam_id,subject,question_count,choice_style) VALUES('replacement-layout-2','replacement-exam-2','Math',10,'latin')",
    );
    await db.query(
      "INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id,status,voided_at) VALUES('void-old','VOID-001','replacement-exam-2','replacement-layout-2','replacement-committee-2','voided',now())",
    );
    const admin: SessionUser = {
      id: "replacement-admin-2", username: "replacement-admin-2", display_name: "Admin", role: "admin",
      committee_id: null, exam_id: "replacement-exam-2", scope_node_id: "org-ministry-eg", must_change_password: false,
    };
    await expect(db.tx((tx) => issueReplacement(tx, admin, {
      oldSerial: "VOID-001",
      reason: "lost",
      reasonNote: "ورقة مفقودة موثقة",
    }))).rejects.toMatchObject({ status: 409, message: "sheet_already_voided" });
  });
});
