import { describe, it, expect } from "vitest";
import { GENESIS_HASH, makeEvent, verifyChain, canonicalJson, type ChainEvent, type EventBody } from "@/lib/hashchain";

const body = (i: number): EventBody => ({ id: "e" + i, exam_id: "x", sheet_id: "s" + (i % 2), stage: "committee_submit", actor_id: "u1", committee_id: "c1", ts: `2026-01-01T00:00:0${i}.000Z`, payload: { result: "ok", n: i } });
function build(n: number): ChainEvent[] {
  const out: ChainEvent[] = [];
  let prev = GENESIS_HASH;
  for (let i = 0; i < n; i++) { const e = makeEvent(prev, body(i)); out.push(e); prev = e.hash; }
  return out;
}

describe("custody hash chain", () => {
  it("canonical JSON ignores key order", () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: 2 } })).toBe(canonicalJson({ a: { c: 2, d: 1 }, b: 1 }));
  });
  it("verifies an intact chain", () => { expect(verifyChain(build(5))).toEqual({ ok: true, count: 5 }); });
  it("detects an edited event", () => {
    const c = build(5);
    c[2] = { ...c[2], payload: { result: "ok", n: 99 } };
    expect(verifyChain(c)).toMatchObject({ ok: false, brokenAt: 2, reason: "hash" });
  });
  it("detects an edit that recomputes its own hash (next link breaks)", () => {
    const c = build(5);
    const { prev_hash, hash, ...b } = c[1];
    void hash;
    c[1] = makeEvent(prev_hash, { ...b, actor_id: "attacker" });
    expect(verifyChain(c)).toMatchObject({ ok: false, brokenAt: 2, reason: "prev_hash" });
  });
  it("detects a deleted and a reordered event", () => {
    const c = build(5);
    expect(verifyChain([c[0], c[2], c[3]]).ok).toBe(false);
    expect(verifyChain([c[1], c[0], c[2]]).ok).toBe(false);
  });
  it("empty chain is valid", () => { expect(verifyChain([])).toEqual({ ok: true, count: 0 }); });
});
