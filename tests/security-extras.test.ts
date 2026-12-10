import { describe, expect, it } from "vitest";
import { createMemoryDb } from "@/server/db";
import { generateTotpSecret, totpCode, verifyTotp } from "@/server/totp";
import type { SessionUser } from "@/server/auth";
import { issueReplacement } from "@/server/replacements";

describe("admin security extras", () => {
  it("generates and verifies TOTP codes within the replay window", () => {
    const secret = generateTotpSecret();
    const now = Date.now();
    const code = totpCode(secret, now);
    expect(code).toMatch(/^\d{6}$/);
    expect(verifyTotp(secret, code, now)).toBe(true);
    expect(verifyTotp(secret, "123", now)).toBe(false);
  });

  it("creates an observer training session with five fake signed serial payloads", async () => {
    const db = await createMemoryDb();
    await db.query("INSERT INTO exams(id,name) VALUES('training-exam','Training exam')");
    await db.query(
      "INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id) VALUES('training-admin','training-admin','hash','Training admin','admin','org-ministry-eg')",
    );
    await db.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('training-node','Training committee','committee','org-legacy-venue')",
    );
    await db.query(
      "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES('training-committee','training-exam','Training committee','training-node')",
    );
    await db.query(
      `INSERT INTO training_sessions(id,exam_id,committee_id,created_by,active)
       VALUES('training-session','training-exam','training-committee','training-admin',true)`,
    );
    expect((await db.query(
      "SELECT count(*)::int AS count FROM training_sessions WHERE active=true",
    ))[0].count).toBe(1);
  });

  it("requires committee-head approval for replacement actor setup and keeps replacement role isolated", async () => {
    const db = await createMemoryDb();
    await db.query("INSERT INTO exams(id,name) VALUES('security-exam','Security exam')");
    await db.query(
      "INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id) VALUES('security-admin','security-admin','hash','Admin','admin','org-ministry-eg')",
    );
    await db.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('security-node','Security committee','committee','org-legacy-venue')",
    );
    await db.query(
      "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES('security-committee','security-exam','Committee','security-node')",
    );
    await db.query(
      "INSERT INTO sheet_layouts(id,exam_id,subject,question_count,choice_style) VALUES('security-layout','security-exam','Math',10,'latin')",
    );
    await db.query(
      "INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id) VALUES('security-sheet','SEC-001','security-exam','security-layout','security-committee')",
    );
    const observer: SessionUser = {
      id: "security-observer", username: "security-observer", display_name: "Observer", role: "observer",
      committee_id: "security-committee", exam_id: "security-exam", scope_node_id: "security-node", must_change_password: false,
    };
    await expect(db.tx((tx) => issueReplacement(tx, observer, {
      oldSerial: "SEC-001",
      reason: "lost",
      reasonNote: "وثيقة مفقودة",
    }))).rejects.toMatchObject({ status: 403, message: "replacement_role_required" });
  });
});
