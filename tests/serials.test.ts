import { describe, expect, it } from "vitest";
import { createMemoryDb } from "@/server/db";
import { allocateNationalSerial, createNationalSerial, isValidNationalSerial, luhnCheckDigit } from "@/server/serials";

describe("national serials", () => {
  it("creates and validates a Luhn check digit across the fixed-width components", () => {
    const serial = createNationalSerial("123", "45678", 9);
    expect(serial).toMatch(/^123-45678-0009-\d$/);
    expect(isValidNationalSerial(serial)).toBe(true);
    expect(isValidNationalSerial(serial.replace(/.$/, serial.endsWith("-0") ? "1" : "0"))).toBe(false);
    expect(luhnCheckDigit("123456780009")).toBe(serial.at(-1));
  });

  it("allocates successive serials from the committee's stored range", async () => {
    const db = await createMemoryDb();
    await db.query("INSERT INTO exams(id,name) VALUES('serial-exam','Serial exam')");
    await db.query("INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES('serial-node','Serial committee','committee','org-legacy-venue')");
    await db.query(
      "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES('serial-committee','serial-exam','Serial committee','serial-node')",
    );
    await db.query("INSERT INTO exams(id,name) VALUES('serial-exam-2','Second serial exam')");

    const first = await db.tx((q) => allocateNationalSerial(q, "serial-exam", "serial-committee"));
    const second = await db.tx((q) => allocateNationalSerial(q, "serial-exam", "serial-committee"));
    expect(first).toMatch(/^001-\d{5}-0001-\d$/);
    expect(second).toMatch(/^001-\d{5}-0002-\d$/);
    expect(isValidNationalSerial(first)).toBe(true);
    const secondExamSerial = await db.tx((q) => allocateNationalSerial(q, "serial-exam-2", "serial-committee"));
    expect(secondExamSerial).toMatch(/^002-\d{5}-0001-\d$/);
    expect((await db.query("SELECT next_sequence FROM committee_serial_ranges WHERE committee_id='serial-committee' AND exam_id='serial-exam'"))[0].next_sequence).toBe(3);
    expect((await db.query("SELECT next_sequence FROM committee_serial_ranges WHERE committee_id='serial-committee' AND exam_id='serial-exam-2'"))[0].next_sequence).toBe(2);

    await db.query("UPDATE committee_serial_ranges SET next_sequence=9999 WHERE committee_id='serial-committee' AND exam_id='serial-exam'");
    const last = await db.tx((q) => allocateNationalSerial(q, "serial-exam", "serial-committee"));
    expect(last).toMatch(/^001-\d{5}-9999-\d$/);
    await expect(db.tx((q) => allocateNationalSerial(q, "serial-exam", "serial-committee")))
      .rejects.toMatchObject({ status: 409, message: "serial_range_exhausted" });
    expect((await db.query("SELECT next_sequence FROM committee_serial_ranges WHERE committee_id='serial-committee' AND exam_id='serial-exam'"))[0].next_sequence).toBe(10000);
  });

  it("does not allocate serials from another exam's committee", async () => {
    const db = await createMemoryDb();
    await expect(db.tx((q) => allocateNationalSerial(q, "missing-exam", "missing-committee")))
      .rejects.toMatchObject({ status: 409, message: "serial_range_not_found" });
  });
});
