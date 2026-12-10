import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createMemoryDb } from "@/server/db";

describe("Egypt governorate migration", () => {
  it("adds all 27 governorates with ministry closure paths and is repeatable", async () => {
    const db = await createMemoryDb();
    const migration = readFileSync(path.join(process.cwd(), "migrations", "012_egypt_governorates.sql"), "utf8");
    const expectedNames = [
      "القاهرة", "الجيزة", "الإسكندرية", "الدقهلية", "البحر الأحمر", "البحيرة", "الفيوم",
      "الغربية", "الإسماعيلية", "المنوفية", "المنيا", "القليوبية", "الوادي الجديد", "السويس",
      "أسوان", "أسيوط", "بني سويف", "بورسعيد", "دمياط", "الشرقية", "جنوب سيناء",
      "كفر الشيخ", "مطروح", "الأقصر", "قنا", "شمال سيناء", "سوهاج",
    ];

    const governorates = await db.query<{ id: string; name: string }>(
      `SELECT id, name
         FROM org_nodes
        WHERE id LIKE 'org-eg-gov-%'
          AND node_type='governorate'
          AND parent_id='org-ministry-eg'
        ORDER BY name`,
    );

    expect(governorates).toHaveLength(27);
    expect(new Set(governorates.map(({ name }) => name))).toEqual(new Set(expectedNames));
    expect((await db.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM org_node_closure
        WHERE ancestor_id='org-ministry-eg'
          AND descendant_id LIKE 'org-eg-gov-%'
          AND depth=1`,
    ))[0].count).toBe(27);
    const heatmap = await db.query<{ count: number }>(
      `SELECT count(DISTINCT governorate.id)::int AS count
         FROM org_nodes governorate
         LEFT JOIN org_node_closure committee_path ON committee_path.ancestor_id=governorate.id
         LEFT JOIN committees c ON c.org_node_id=committee_path.descendant_id AND c.exam_id='empty-exam'
        WHERE governorate.node_type='governorate'
          AND governorate.id LIKE 'org-eg-gov-%'`,
    );
    expect(heatmap[0].count).toBe(27);

    await db.exec(migration);
    expect((await db.query(
      `SELECT id FROM org_nodes
        WHERE id LIKE 'org-eg-gov-%' AND node_type='governorate' AND parent_id='org-ministry-eg'`,
    ))).toHaveLength(27);
  });

  it("places existing administrations under cities without breaking committee scope paths", async () => {
    const db = await createMemoryDb();
    const migration = readFileSync(path.join(process.cwd(), "migrations", "013_cities.sql"), "utf8");
    const cities = await db.query<{ id: string; parent_id: string }>(
      `SELECT id,parent_id FROM org_nodes
        WHERE id LIKE 'org-city-unmapped-org-eg-gov-%' AND node_type='city'`,
    );
    expect(cities).toHaveLength(27);

    const legacy = await db.query<{ node_type: string; parent_type: string; depth: number }>(
      `SELECT node.node_type,parent.node_type AS parent_type,path.depth
         FROM org_nodes node
         JOIN org_nodes parent ON parent.id=node.parent_id
         JOIN org_node_closure path ON path.ancestor_id='org-legacy-governorate'
                                  AND path.descendant_id='org-legacy-venue'
        WHERE node.id='org-legacy-directorate'`,
    );
    expect(legacy).toEqual([{ node_type: "education_directorate", parent_type: "city", depth: 3 }]);

    const city = await db.query<{ id: string; parent_id: string }>(
      `SELECT id,parent_id FROM org_nodes
        WHERE id='org-city-unmapped-org-eg-gov-cairo'`,
    );
    expect(city).toHaveLength(1);
    expect(city[0].parent_id).toBe("org-eg-gov-cairo");

    await db.exec(migration);
    expect(await db.query(
      `SELECT id FROM org_nodes
        WHERE id LIKE 'org-city-unmapped-org-eg-gov-%' AND node_type='city'`,
    )).toHaveLength(27);
  });
});
