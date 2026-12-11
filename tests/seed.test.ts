import { afterEach, describe, expect, it, vi } from "vitest";
import { seed } from "../scripts/seed";

const originalEnv = {
  databaseUrl: process.env.DATABASE_URL,
  migrationDatabaseUrl: process.env.MIGRATION_DATABASE_URL,
};

afterEach(() => {
  vi.unstubAllEnvs();
  if (originalEnv.databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalEnv.databaseUrl;
  if (originalEnv.migrationDatabaseUrl === undefined) delete process.env.MIGRATION_DATABASE_URL;
  else process.env.MIGRATION_DATABASE_URL = originalEnv.migrationDatabaseUrl;
});

describe("demo seed safety", () => {
  it("refuses to seed production or externally configured databases", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(seed()).rejects.toThrow("Demo seed data is restricted to local development");

    vi.stubEnv("NODE_ENV", "test");
    process.env.DATABASE_URL = "postgres://example.invalid/database";
    await expect(seed()).rejects.toThrow("Demo seed data is restricted to local development");

    delete process.env.DATABASE_URL;
    process.env.MIGRATION_DATABASE_URL = "postgres://example.invalid/migrations";
    await expect(seed()).rejects.toThrow("Demo seed data is restricted to local development");
  });
});
