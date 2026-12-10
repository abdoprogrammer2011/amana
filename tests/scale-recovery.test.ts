import { describe, expect, it } from "vitest";
import { createMemoryDb } from "@/server/db";
import { replayOfflineEvent, storeOfflineEvent } from "@/server/offline-events";
import type { SessionUser } from "@/server/auth";

describe("offline event idempotency and summary refresh", () => {
  it("returns the original result for replayed client event ids", async () => {
    const db = await createMemoryDb();
    await db.query(
      "INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id) VALUES('offline-user','offline-user','hash','Offline','observer','org-ministry-eg')",
    );
    await db.query("INSERT INTO exams(id,name) VALUES('offline-exam','Offline exam')");
    const user: SessionUser = {
      id: "offline-user", username: "offline-user", display_name: "Offline", role: "observer",
      committee_id: null, exam_id: "offline-exam", scope_node_id: "org-ministry-eg", must_change_password: false,
    };
    await db.tx(async (tx) => {
      await storeOfflineEvent(tx, user, {
        clientEventId: "offline-bind-0001",
        examId: "offline-exam",
        eventType: "bind",
        payload: { serial: "001-00001-0001-6" },
        result: { ok: true, code: "bound", serial: "001-00001-0001-6" },
      });
    });
    const replay = await db.tx((tx) => replayOfflineEvent(tx, user, {
      clientEventId: "offline-bind-0001",
      examId: "offline-exam",
      eventType: "bind",
      payload: { serial: "001-00001-0001-6" },
    }));
    expect(replay).toEqual({
      ok: true,
      code: "already_synced",
      result: { ok: true, code: "bound", serial: "001-00001-0001-6" },
    });
  });

  it("refreshes committee summary rows and returns actual counts", async () => {
    const db = await createMemoryDb();
    await db.query("INSERT INTO exams(id,name) VALUES('summary-exam','Summary exam')");
    await db.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('summary-node','Summary committee','committee','org-legacy-venue')",
    );
    await db.query(
      "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES('summary-committee','summary-exam','Summary committee','summary-node')",
    );
    await db.query(
      "INSERT INTO sheet_layouts(id,exam_id,subject,question_count,choice_style) VALUES('summary-layout','summary-exam','Math',10,'latin')",
    );
    await db.query(
      "INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id) VALUES('summary-sheet','SUMMARY-001','summary-exam','summary-layout','summary-committee')",
    );
    await db.query("SELECT refresh_exam_committee_summary('summary-exam')");
    const row = (await db.query(
      "SELECT printed,bound,submitted,open_flags FROM exam_committee_summary WHERE exam_id='summary-exam'",
    ))[0];
    expect(row).toMatchObject({ printed: 1, bound: 0, submitted: 0, open_flags: 0 });
  });
});
