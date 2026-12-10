import { describe, expect, it } from "vitest";
import { createMemoryDb } from "@/server/db";
import { auditPrint, processPrintJob } from "@/server/print-jobs";
import { generateKeypair } from "@/lib/crypto/server-keys";

describe("print jobs", () => {
  it("creates a committee PDF artifact and audit record", async () => {
    const keys = generateKeypair();
    process.env.AMANA_SIGNING_KEYS = JSON.stringify([{ id: "k_test", seedB64: keys.seedB64 }]);
    process.env.AMANA_ACTIVE_KEY_ID = "k_test";
    process.env.NEXT_PUBLIC_AMANA_PUBLIC_KEYS = JSON.stringify({ k_test: keys.publicKeyB64u });
    const db = await createMemoryDb();
    await db.query(
      "INSERT INTO exams(id,name) VALUES('print-exam','Print exam')",
    );
    await db.query(
      "INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id) VALUES('print-admin','print-admin','hash','Print admin','admin','org-ministry-eg')",
    );
    await db.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('print-node','Print committee','committee','org-legacy-venue')",
    );
    await db.query(
      "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES('print-committee','print-exam','Committee 1','print-node')",
    );
    await db.query(
      "INSERT INTO sheet_layouts(id,exam_id,subject,question_count,choice_style,manifest) VALUES('print-layout','print-exam','Math',10,'latin','{}'::jsonb)",
    );
    await db.query(
      "INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id) VALUES('print-sheet','PRINT-001','print-exam','print-layout','print-committee')",
    );

    await db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO print_jobs(id,request_id,exam_id,committee_id,kind,status,total_items,requested_by)
         VALUES('print-job','print-request','print-exam','print-committee','committee_pdf','queued',1,'print-admin')`,
      );
      await auditPrint(tx, {
        actorId: "print-admin",
        actorRole: "admin",
        action: "print_job_created",
        scope: "committee",
        examId: "print-exam",
        committeeId: "print-committee",
        details: { requestId: "print-request" },
      });
      const job = (await tx.query("SELECT * FROM print_jobs WHERE id='print-job'"))[0];
      await processPrintJob(tx, job);
    });

    const job = (await db.query("SELECT status,progress,completed_items,total_items,error FROM print_jobs WHERE id='print-job'"))[0];
    expect(job).toEqual({ status: "completed", progress: 100, completed_items: 1, total_items: 1, error: null });
    const artifact = (await db.query("SELECT mime_type,filename,size_bytes FROM print_artifacts WHERE job_id='print-job'"))[0];
    expect(artifact).toMatchObject({ mime_type: "application/pdf" });
    expect(String(artifact.filename)).toContain("print-committee");
    expect(Number(artifact.size_bytes)).toBeGreaterThan(100);
    expect((await db.query("SELECT action FROM admin_audit_log WHERE action='print_job_created'")).length).toBe(1);
  });

  it("marks a print job failed when no sheets are available", async () => {
    const db = await createMemoryDb();
    await db.query("INSERT INTO exams(id,name) VALUES('print-empty','Print empty')");
    await db.query(
      "INSERT INTO users(id,username,password_hash,display_name,role,scope_node_id) VALUES('print-admin','print-admin','hash','Admin','admin','org-ministry-eg')",
    );
    await db.query(
      "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('empty-node','Empty committee','committee','org-legacy-venue')",
    );
    await db.query(
      "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES('empty-committee','print-empty','Empty','empty-node')",
    );
    await db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO print_jobs(id,request_id,exam_id,committee_id,kind,status,total_items,requested_by)
         VALUES('empty-job','empty-request','print-empty','empty-committee','committee_pdf','queued',1,'print-admin')`,
      );
      const job = (await tx.query("SELECT * FROM print_jobs WHERE id='empty-job'"))[0];
      await processPrintJob(tx, job);
    });
    expect((await db.query("SELECT status,error FROM print_jobs WHERE id='empty-job'"))[0]).toMatchObject({
      status: "failed",
      error: "no_sheets",
    });
  });
});
