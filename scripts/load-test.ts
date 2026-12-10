import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createMemoryDb } from "../src/server/db";

const EXAM_ID = "load-test-exam";
const COMMITTEE_COUNT = 200;
const SHEET_COUNT = 10_000;
const SHEETS_PER_COMMITTEE = SHEET_COUNT / COMMITTEE_COUNT;
const BATCH_SIZE = 200;

function valueRows(rowCount: number, width: number, offset = 0): string {
  return Array.from({ length: rowCount }, (_, row) => {
    const values = Array.from({ length: width }, (_, column) => `$${offset + row * width + column + 1}`);
    return `(${values.join(",")})`;
  }).join(",");
}

async function insertBatches(
  query: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>,
  table: string,
  columns: string[],
  rows: unknown[][],
  batchSize = BATCH_SIZE,
) {
  for (let start = 0; start < rows.length; start += batchSize) {
    const batch = rows.slice(start, start + batchSize);
    await query(
      `INSERT INTO ${table}(${columns.join(",")}) VALUES ${valueRows(batch.length, columns.length)}`,
      batch.flat(),
    );
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function main() {
  const db = await createMemoryDb();
  const seedStarted = performance.now();
  const committeeRows = Array.from({ length: COMMITTEE_COUNT }, (_, index) => {
    const suffix = String(index + 1).padStart(3, "0");
    return {
      id: `load-committee-${suffix}`,
      nodeId: `load-committee-node-${suffix}`,
      name: `لجنة اختبار ${suffix}`,
    };
  });

  await db.tx(async (q) => {
    await q.query("INSERT INTO exams(id,name) VALUES($1,$2)", [EXAM_ID, "اختبار تحميل محلي"]);
    await q.query(
      `INSERT INTO sheet_layouts(
         id,exam_id,subject,question_count,choice_style,essay_count,essay_lines,
         exam_round,exam_year,choice_count,true_false,answer_columns,demo_watermark,manifest
       ) VALUES($1,$2,$3,50,'arabic',0,5,'اختبار تحميل',2026,4,false,2,false,'{}'::jsonb)`,
      ["load-test-layout", EXAM_ID, "مادة اختبار التحميل"],
    );
    await insertBatches(
      q.query,
      "org_nodes",
      ["id", "name", "node_type", "parent_id"],
      committeeRows.map((committee) => [committee.nodeId, committee.name, "committee", "org-legacy-venue"]),
    );
    await insertBatches(
      q.query,
      "committees",
      ["id", "exam_id", "name", "expected_students", "org_node_id"],
      committeeRows.map((committee) => [committee.id, EXAM_ID, committee.name, SHEETS_PER_COMMITTEE, committee.nodeId]),
    );

    const sheets = Array.from({ length: SHEET_COUNT }, (_, index) => {
      const committee = committeeRows[Math.floor(index / SHEETS_PER_COMMITTEE)];
      return [
        randomUUID(),
        `LOAD-${String(index + 1).padStart(8, "0")}`,
        EXAM_ID,
        "load-test-layout",
        committee.id,
      ];
    });
    await insertBatches(q.query, "sheets", ["id", "serial", "exam_id", "layout_id", "committee_id"], sheets);
  });
  const seedMs = performance.now() - seedStarted;

  const summaryQuery = `
    SELECT c.id, c.name, count(s.id)::int AS issued
    FROM committees c
    LEFT JOIN sheets s ON s.committee_id=c.id AND s.exam_id=c.exam_id
    WHERE c.exam_id=$1
    GROUP BY c.id, c.name
    ORDER BY c.id`;
  const summaryTimings: number[] = [];
  let summaryRows: Record<string, unknown>[] = [];
  for (let run = 0; run < 5; run++) {
    const started = performance.now();
    summaryRows = await db.query(summaryQuery, [EXAM_ID]);
    summaryTimings.push(performance.now() - started);
  }

  const pageTimings: number[] = [];
  let pageRows: Record<string, unknown>[] = [];
  for (let run = 0; run < 5; run++) {
    const started = performance.now();
    pageRows = await db.query(
      "SELECT serial,committee_id,status FROM sheets WHERE exam_id=$1 ORDER BY serial LIMIT 100 OFFSET 0",
      [EXAM_ID],
    );
    pageTimings.push(performance.now() - started);
  }

  const totalSheets = summaryRows.reduce((total, row) => total + Number(row.issued), 0);
  if (summaryRows.length !== COMMITTEE_COUNT || totalSheets !== SHEET_COUNT || pageRows.length !== 100) {
    throw new Error(`Load test data check failed: committees=${summaryRows.length}, sheets=${totalSheets}, page=${pageRows.length}`);
  }

  console.log(JSON.stringify({
    database: "PGlite in-memory; schema migration included, benchmark excludes migration time",
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
    dataset: { committees: COMMITTEE_COUNT, sheets: totalSheets, sheetsPerCommittee: SHEETS_PER_COMMITTEE },
    elapsedMs: {
      seed: Number(seedMs.toFixed(1)),
      committeeSummaryMedianOf5: Number(median(summaryTimings).toFixed(1)),
      first100SheetsMedianOf5: Number(median(pageTimings).toFixed(1)),
    },
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error("Load test failed:", error);
  process.exitCode = 1;
});
