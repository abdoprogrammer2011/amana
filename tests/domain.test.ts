import { describe, it, expect, beforeAll } from "vitest";
import { randomBytes } from "node:crypto";

// Environment must exist before the server modules read it.
import { generateKeypair, privateKeyFromSeed, makePayload } from "@/lib/crypto/server-keys";
const kp = generateKeypair();
process.env.AMANA_PRIVATE_KEY = kp.seedB64;
process.env.NEXT_PUBLIC_AMANA_PUBLIC_KEY = kp.publicKeyB64u;
process.env.PII_KEY = randomBytes(32).toString("base64");
process.env.SESSION_SECRET = randomBytes(32).toString("base64");
process.env.PGLITE_DIR = "memory";

import { getDb } from "@/server/db";
import { loadUser, type SessionUser } from "@/server/auth";
import { seed } from "../scripts/seed";
import { bindSheet, submitSheet, receiveSheet, closeCommittee, loadChain, verifyExamChain, FingerprintSchema, fingerprintMatchesLayout } from "@/server/domain";
import { purgeExpiredPii } from "@/server/purge";
import { decryptPii } from "@/lib/crypto/pii";
import { fingerprintHash } from "@/lib/vision/reader";
import type { Fingerprint } from "@/lib/vision/types";

const priv = privateKeyFromSeed(kp.seedB64);
const pay = (n: number) => makePayload(priv, String(n));
const fp = (answers: string, code: string, extra: Partial<Fingerprint> = {}): Fingerprint => ({
  v: 1, answers, conf: Array(50).fill(1), code, confidence: 1, ambiguous: 0, registration: 1, quality: "ok", reasons: [],
  thresholds: { marked: 0.5, ambiguousBelow: 0.3, adaptive: true }, ...extra,
});
const A1 = "ABCD".repeat(12) + "AB", A2 = "DCBA".repeat(12) + "DC";
let obs: SessionUser, head: SessionUser, control: SessionUser, grader: SessionUser, obs2: SessionUser, obs3: SessionUser;
let id = 0;
const cid = () => "client-" + String(++id).padStart(6, "0");

async function insertTestCommittee(db: Awaited<ReturnType<typeof getDb>>, committeeId: string, examId: string, name: string) {
  const nodeId = `org-${committeeId}`;
  await db.query(
    "INSERT INTO org_nodes(id,name,node_type,parent_id) VALUES($1,$2,'committee','org-legacy-venue')",
    [nodeId, name],
  );
  await db.query(
    "INSERT INTO committees(id,exam_id,name,org_node_id) VALUES($1,$2,$3,$4)",
    [committeeId, examId, name, nodeId],
  );
}

describe("layout-aware fingerprint validation", () => {
  it("accepts configured answer counts and requires a matching confidence vector", () => {
    const answers = "ABCDABCDAB";
    expect(FingerprintSchema.safeParse({ ...fp(answers, "20250001"), conf: Array(answers.length).fill(1) }).success).toBe(true);
    expect(FingerprintSchema.safeParse({ ...fp(answers, "20250001"), conf: Array(50).fill(1) }).success).toBe(false);
  });
  it("rejects fingerprints using a choice outside the printed layout", () => {
    expect(fingerprintMatchesLayout(fp("ABC", "20250001"), 3, 3)).toBe(true);
    expect(fingerprintMatchesLayout(fp("ABF", "20250001"), 3, 3)).toBe(false);
  });
});

beforeAll(async () => {
  await seed({ password: "test-pass-1" });
  const db = await getDb();
  const get = async (name: string) => loadUser((await db.query<{ id: string }>("SELECT id FROM users WHERE username=$1", [name]))[0].id) as Promise<SessionUser>;
  obs = await get("obs1"); head = await get("head1"); control = await get("control1"); grader = await get("grader1"); obs2 = await get("obs2"); obs3 = await get("obs3");
});

describe("seed", () => {
  it("creates 1 exam, 3 committees, 30 sheets with unique serials", async () => {
    const db = await getDb();
    expect((await db.query<any>("SELECT count(*)::int n FROM sheets"))[0].n).toBe(30);
    expect((await db.query<any>("SELECT count(*)::int n FROM committees"))[0].n).toBe(3);
  });
});

describe("committee assignments", () => {
  it("requires an explicit active committee and rejects assignments from another exam", async () => {
    const db = await getDb();
    const examId = obs.exam_id!;
    await insertTestCommittee(db, "committee-extra-auth-test", examId, "Committee extra");
    await db.query(
      "INSERT INTO user_committee_assignments(user_id, committee_id, scope_node_id) VALUES($1,$2,$3)",
      [obs.id, "committee-extra-auth-test", "org-committee-extra-auth-test"],
    );
    expect((await loadUser(obs.id))?.committee_id).toBeNull();
    expect((await loadUser(obs.id, "committee-extra-auth-test"))?.committee_id).toBe("committee-extra-auth-test");

    await db.query("INSERT INTO exams(id, name) VALUES($1,$2)", ["exam-other-auth-test", "Other exam"]);
    await insertTestCommittee(db, "committee-other-auth-test", "exam-other-auth-test", "Other committee");
    await db.query(
      "INSERT INTO user_committee_assignments(user_id, committee_id, scope_node_id) VALUES($1,$2,$3)",
      [obs.id, "committee-other-auth-test", "org-committee-other-auth-test"],
    );
    expect((await loadUser(obs.id, "committee-other-auth-test"))?.committee_id).toBeNull();
  });
});

describe("binding", () => {
  it("binds a genuine sheet and encrypts the student name at rest", async () => {
    const db = await getDb();
    const r = await db.tx((q) => bindSheet(q, obs, { clientId: cid(), payload: pay(100001), studentCode: "20250001", studentName: "أحمد محمد" }));
    expect(r).toMatchObject({ ok: true, code: "bound" });
    const row = (await db.query<any>("SELECT student_name_enc FROM bindings"))[0];
    expect(row.student_name_enc).not.toContain("أحمد");
    expect(decryptPii(row.student_name_enc)).toBe("أحمد محمد");
  });
  it("rejects a forged QR and raises a high flag", async () => {
    const db = await getDb();
    const forged = makePayload(privateKeyFromSeed(generateKeypair().seedB64), "100002");
    const r = await db.tx((q) => bindSheet(q, obs, { clientId: cid(), payload: forged, studentCode: "20250002", studentName: "طالب مزور" }));
    expect(r).toMatchObject({ ok: false, code: "forged" });
    expect((await db.query<any>("SELECT severity FROM flags WHERE type='forged_signature'"))[0].severity).toBe("high");
    expect((await db.query<any>("SELECT count(*)::int n FROM bindings WHERE sheet_id=(SELECT id FROM sheets WHERE serial='100002')"))[0].n).toBe(0);
  });
  it("cannot bind one serial to two students; second attempt is flagged", async () => {
    const db = await getDb();
    const r = await db.tx((q) => bindSheet(q, obs, { clientId: cid(), payload: pay(100001), studentCode: "20250099", studentName: "طالب آخر" }));
    expect(r).toMatchObject({ ok: false, code: "already_bound" });
    expect((await db.query<any>("SELECT count(*)::int n FROM flags WHERE type='duplicate_binding'"))[0].n).toBe(1);
  });
  it("is idempotent for a replayed offline-queue item", async () => {
    const db = await getDb();
    const c = cid();
    const a = await db.tx((q) => bindSheet(q, obs3, { clientId: c, payload: pay(100003), studentCode: "20250003", studentName: "طالب ثالث" }));
    const b = await db.tx((q) => bindSheet(q, obs3, { clientId: c, payload: pay(100003), studentCode: "20250003", studentName: "طالب ثالث" }));
    expect(a.code).toBe("bound");
    expect(b.code).toBe("already_synced");
  });
  it("only observers/heads can bind", async () => {
    const db = await getDb();
    await expect(db.tx((q) => bindSheet(q, control, { clientId: cid(), payload: pay(100004), studentCode: "20250004", studentName: "طالب رابع" }))).rejects.toThrow("forbidden");
  });
  it("rejects binding a sheet allocated to another committee", async () => {
    const db = await getDb();
    const r = await db.tx((q) => bindSheet(q, obs, { clientId: cid(), payload: pay(100005), studentCode: "20250005", studentName: "طالب خامس" }));
    expect(r).toMatchObject({ ok: false, code: "wrong_committee" });
    expect((await db.query<any>("SELECT count(*)::int n FROM bindings WHERE sheet_id=(SELECT id FROM sheets WHERE serial='100005')"))[0].n).toBe(0);
  });
});

describe("custody: swap detection and chain integrity", () => {
  it("submit -> control receive matches for the same sheet", async () => {
    const db = await getDb();
    // second sheet bound + submitted with different answers
    await db.tx((q) => bindSheet(q, obs2, { clientId: cid(), payload: pay(100005), studentCode: "20250005", studentName: "طالب خامس" }));
    const s1 = await db.tx((q) => submitSheet(q, obs, { clientId: cid(), payload: pay(100001), fingerprint: fp(A1, "20250001") }, { mime: "image/jpeg", data: new Uint8Array([1, 2, 3]) }));
    const s2 = await db.tx((q) => submitSheet(q, obs2, { clientId: cid(), payload: pay(100005), fingerprint: fp(A2, "20250005") }, null));
    expect(s1).toMatchObject({ ok: true, code: "submitted" });
    expect(s2.ok).toBe(true);
    // re-submitting the same stage is flagged
    const dup = await db.tx((q) => submitSheet(q, obs, { clientId: cid(), payload: pay(100001), fingerprint: fp(A1, "20250001") }, null));
    expect(dup).toMatchObject({ ok: false, code: "duplicate_scan" });
    const noisy = A1.replace("A", "B"); // 1 difference, within K=2
    const ok = await db.tx((q) => receiveSheet(q, control, "control_receive", { payload: pay(100001), fingerprint: fp(noisy, "20250001") }, null));
    expect(ok).toMatchObject({ ok: true, code: "match" });
  });
  it("detects two sheets swapped between submit and control receive", async () => {
    const db = await getDb();
    // Physical sheet B (answers A2, code 20250005) presented under serial 100005's QR is fine; the swap is
    // sheet B's paper carrying sheet A's QR: serial 100005 scanned, but the paper holds A1/20250001.
    const r = await db.tx((q) => receiveSheet(q, control, "control_receive", { payload: pay(100005), fingerprint: fp(A1, "20250001") }, null));
    expect(r).toMatchObject({ ok: false, code: "mismatch", rescanAllowed: true });
    expect((await db.query<any>("SELECT severity FROM flags WHERE type='mismatch'"))[0].severity).toBe("high");
    expect((await db.query<any>("SELECT status FROM sheets WHERE serial='100005'"))[0].status).toBe("disputed");
  });
  it("asks for a re-scan on low quality and stores no event", async () => {
    const db = await getDb();
    const before = (await db.query<any>("SELECT count(*)::int n FROM custody_events"))[0].n;
    const r = await db.tx((q) => receiveSheet(q, control, "control_receive", { payload: pay(100005), fingerprint: fp(A2, "20250005", { quality: "low", reasons: ["too_many_ambiguous"], ambiguous: 9 }) }, null));
    expect(r).toMatchObject({ ok: false, code: "low_quality", rescan: true });
    expect((await db.query<any>("SELECT count(*)::int n FROM custody_events"))[0].n).toBe(before);
  });
  it("a correct re-scan after a mismatch is accepted", async () => {
    const db = await getDb();
    const r = await db.tx((q) => receiveSheet(q, control, "control_receive", { payload: pay(100005), fingerprint: fp(A2, "20250005") }, null));
    expect(r).toMatchObject({ ok: true, code: "match" });
  });
  it("grading stage requires control stage (out of order is flagged)", async () => {
    const db = await getDb();
    await db.tx((q) => bindSheet(q, obs, { clientId: cid(), payload: pay(100006), studentCode: "20250006", studentName: "طالب سادس" }));
    const r = await db.tx((q) => receiveSheet(q, grader, "grading_receive", { payload: pay(100006), fingerprint: fp(A1, "20250006") }, null));
    expect(r).toMatchObject({ ok: false, code: "out_of_order" });
  });
  it("a control user cannot use the grading endpoint", async () => {
    const db = await getDb();
    await expect(db.tx((q) => receiveSheet(q, control, "grading_receive", { payload: pay(100001), fingerprint: fp(A1, "20250001") }, null))).rejects.toThrow("forbidden");
  });
  it("chain verifies, then detects a manually edited custody event", async () => {
    const db = await getDb();
    expect((await verifyExamChain(db, "exam-demo")).ok).toBe(true);
    const chain = await loadChain(db, "exam-demo");
    expect(chain.length).toBeGreaterThan(5);
    await db.query(`UPDATE custody_events SET payload = jsonb_set(payload, '{result}', '"match"') WHERE id = $1`, [chain.find((e) => e.stage === "control_receive" && (e.payload as any).result === "mismatch")!.id]);
    const v = await verifyExamChain(db, "exam-demo");
    expect(v.ok).toBe(false);
  });
});

describe("committee close", () => {
  it("blocks close when present count differs, flags it, and only a head can force", async () => {
    const db = await getDb();
    const r = await db.tx((q) => closeCommittee(q, obs, { presentCount: 9 }));
    expect(r).toMatchObject({ ok: false, code: "count_mismatch", canForce: false });
    const f = await db.tx((q) => closeCommittee(q, obs, { presentCount: 9, force: true }));
    expect(f.ok).toBe(false);
  });
  it("closes when present == bound == submitted (committee 2 with matching counts)", async () => {
    const db = await getDb();
    const o2 = obs2;
    await db.tx((q) => bindSheet(q, o2, { clientId: cid(), payload: pay(100020), studentCode: "20250020", studentName: "طالب عشرون" }));
    await db.tx((q) => submitSheet(q, o2, { clientId: cid(), payload: pay(100020), fingerprint: fp(A1, "20250020") }, null));
    expect(await db.tx((q) => closeCommittee(q, o2, { presentCount: 2 }))).toMatchObject({ ok: true, code: "closed", bound: 2, submitted: 2 });
  });
  it("row-level scope: committee 2 observer cannot submit a sheet bound in committee 1", async () => {
    const db = await getDb();
    const r = await db.tx((q) => submitSheet(q, obs2, { clientId: cid(), payload: pay(100001), fingerprint: fp(A1, "20250001") }, null));
    expect(r).toMatchObject({ ok: false, code: "wrong_committee" });
  });
});

describe("PII retention", () => {
  it("keeps names before approval and purges them N days after approval", async () => {
    const db = await getDb();
    expect(await purgeExpiredPii(db, 30)).toBe(0);
    await db.query("UPDATE exams SET approved_at = now() - interval '10 days' WHERE id='exam-demo'");
    expect(await purgeExpiredPii(db, 30)).toBe(0);
    await db.query("UPDATE exams SET approved_at = now() - interval '31 days' WHERE id='exam-demo'");
    expect(await purgeExpiredPii(db, 30)).toBeGreaterThan(0);
    expect((await db.query<any>("SELECT count(*)::int n FROM bindings WHERE student_name_enc IS NOT NULL"))[0].n).toBe(0);
    expect((await db.query<any>("SELECT count(*)::int n FROM bindings WHERE student_code IS NOT NULL"))[0].n).toBeGreaterThan(0);
  });
  it("fingerprint hash matches stored hash helper", () => {
    expect(fingerprintHash({ answers: A1, code: "20250001" })).toHaveLength(64);
  });
});

describe("custom sheet layouts", () => {
  it("keeps the signed layout, answer count and key-specific grade tied to the serial", async () => {
    const db = await getDb();
    const layoutId = "layout-custom-20";
    const serial = "100031";
    const answers = "ABCD".repeat(5);
    const code = "20250031";
    await db.query(
      "INSERT INTO sheet_layouts(id,exam_id,subject,question_count,choice_style,essay_count,essay_lines) VALUES ($1,'exam-demo','علوم',20,'latin',2,6)",
      [layoutId],
    );
    await db.query(
      "INSERT INTO sheets(id,serial,exam_id,layout_id,committee_id) VALUES ('custom-sheet-31',$1,'exam-demo',$2,'c1')",
      [serial, layoutId],
    );
    const payload = makePayload(priv, serial, layoutId);
    const bind = await db.tx((q) => bindSheet(q, obs, {
      clientId: cid(), payload, studentCode: code, studentName: "طالب تجريبي",
    }));
    expect(bind).toMatchObject({ ok: true, serial });

    const customFingerprint = fp(answers, code, { conf: Array(20).fill(1) });
    const submitted = await db.tx((q) => submitSheet(q, obs, {
      clientId: cid(), payload, fingerprint: customFingerprint,
    }, null));
    expect(submitted).toMatchObject({ ok: true, code: "submitted" });
    const controlResult = await db.tx((q) => receiveSheet(q, control, "control_receive", {
      payload, fingerprint: customFingerprint,
    }, null));
    expect(controlResult).toMatchObject({ ok: true, code: "match" });

    await db.query("UPDATE sheet_layouts SET answer_key=$2 WHERE id=$1", [layoutId, answers]);
    const graded = await db.tx((q) => receiveSheet(q, grader, "grading_receive", {
      payload, fingerprint: customFingerprint,
    }, null));
    expect(graded).toMatchObject({ ok: true, code: "match", grade: { score: 20, total: 20, essayCount: 2 } });
  });
});
