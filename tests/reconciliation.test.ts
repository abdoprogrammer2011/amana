import { describe, expect, it } from "vitest";
import { createMemoryDb } from "@/server/db";
import { getCommitteeReconciliation, recordDistribution } from "@/server/reconciliation";

describe("committee distribution ledger", () => {
  it("is idempotent and prevents distributing more sheets than were issued", async () => {
    const db = await createMemoryDb();
    await db.query("INSERT INTO exams(id,name) VALUES('recon-exam','Reconciliation exam')");
    await db.query(
      "INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id) VALUES('recon-admin','recon-admin','hash','Admin','admin','org-ministry-eg')",
    );
    await db.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('recon-node','Reconciliation committee','committee','org-legacy-venue')",
    );
    await db.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('recon-quiet-node','Quiet committee','committee','org-legacy-venue')",
    );
    await db.query(
      "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES('recon-committee','recon-exam','Committee','recon-node')",
    );
    await db.query(
      "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES('recon-quiet','recon-exam','Quiet committee','recon-quiet-node')",
    );
    await db.query(
      "INSERT INTO sheet_layouts(id,exam_id,subject,question_count,choice_style) VALUES('recon-layout','recon-exam','Math',10,'latin')",
    );
    await db.query(
      `INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id)
       VALUES('recon-sheet-1','recon-1','recon-exam','recon-layout','recon-committee'),
             ('recon-sheet-2','recon-2','recon-exam','recon-layout','recon-committee')`,
    );
    await db.query(
      `INSERT INTO custody_events(id,exam_id,sheet_id,stage,actor_id,committee_id,ts,payload,prev_hash,hash)
       VALUES('recon-event-1','recon-exam','recon-sheet-1','committee_submit','recon-admin','recon-committee',now()::text,'{}','prev','hash')`,
    );

    const distribution = {
      requestId: "0bb39846-d563-4ba3-85e0-59ef695afca1",
      examId: "recon-exam",
      committeeId: "recon-committee",
      quantity: 2,
      actorId: "recon-admin",
    };
    expect(await db.tx((tx) => recordDistribution(tx, distribution))).toEqual({
      alreadyRecorded: false,
      distributed: 2,
    });
    expect(await db.tx((tx) => recordDistribution(tx, distribution))).toEqual({
      alreadyRecorded: true,
      distributed: 2,
    });
    await expect(db.tx((tx) => recordDistribution(tx, {
      ...distribution,
      requestId: "8a231170-8322-4c1a-86fc-40890aa30c72",
      quantity: 1,
    }))).rejects.toMatchObject({
      status: 409,
      message: "distribution_exceeds_issued",
      extra: { issued: 2, distributed: 2, requested: 1 },
    });

    const firstPage = await getCommitteeReconciliation(db, "recon-exam", "2000-01-01T00:00:00Z", 1, 1);
    expect(firstPage.total).toMatchObject({
      count: 2, printed: 2, distributed: 2, submitted: 1, received_control: 0, received_grading: 0, silent_committees: 1,
    });
    expect(firstPage.committees).toHaveLength(1);
    expect(firstPage.committees[0]).toMatchObject({ name: "Committee", printed: 2, distributed: 2, submitted: 1, silent: false });
    expect(firstPage.pageCount).toBe(2);
    const secondPage = await getCommitteeReconciliation(db, "recon-exam", "2000-01-01T00:00:00Z", 2, 1);
    expect(secondPage.committees[0]).toMatchObject({ name: "Quiet committee", event_count: 0, silent: true });
  });
});
