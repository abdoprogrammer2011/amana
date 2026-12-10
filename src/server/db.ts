/**
 * Database access. Production: Postgres via DATABASE_URL (Supabase or any Postgres).
 * Local dev without a server: PGlite (real Postgres compiled to WASM) stored in ./.data/pglite.
 * Both expose the same minimal interface so route code is identical.
 */
import { readdirSync, readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { getDatabasePrincipal, setDatabasePrincipal, withDatabaseContext } from "./db-context";

export type Row = Record<string, any>;
export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  /** Run a multi-statement script (migrations). */
  exec(sql: string): Promise<void>;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
}

async function createPg(url: string): Promise<Db> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 10 });
  async function applyContext(query: (sql: string, params?: unknown[]) => Promise<unknown>) {
    const principal = getDatabasePrincipal();
    if (!principal) return;
    await query(
      `SELECT set_config('amana.user_id',$1,true),
              set_config('amana.role',$2,true),
              set_config('amana.scope_node_id',$3,true),
              set_config('amana.login_username',$4,true),
              set_config('amana.receipt_token',$5,true),
              set_config('amana.system',$6,true)`,
      [principal.userId ?? "", principal.role ?? "", principal.scopeNodeId ?? "", principal.loginUsername ?? "", principal.receiptToken ?? "", principal.system ? "true" : ""],
    );
  }
  return {
    async exec(sql) { await pool.query(sql); },
    async query(sql, params) {
      const principal = getDatabasePrincipal();
      if (!principal) return (await pool.query(sql, params as any[])).rows;
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await applyContext(async (statement, values) => c.query(statement, values as any[]));
        const result = await c.query(sql, params as any[]);
        await c.query("COMMIT");
        return result.rows;
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      } finally {
        c.release();
      }
    },
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await applyContext(async (statement, values) => c.query(statement, values as any[]));
        const r = await fn({ query: async (s, p) => (await c.query(s, p as any[])).rows });
        await c.query("COMMIT");
        return r;
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      } finally {
        c.release();
      }
    },
  };
}

async function createPglite(dir: string | undefined): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  if (dir) mkdirSync(dir, { recursive: true });
  const pg = new PGlite(dir);
  await pg.waitReady;
  async function applyContext(query: (sql: string, params?: unknown[]) => Promise<unknown>) {
    const principal = getDatabasePrincipal() ?? { system: true };
    await query(
      `SELECT set_config('amana.user_id',$1,true),
              set_config('amana.role',$2,true),
              set_config('amana.scope_node_id',$3,true),
              set_config('amana.login_username',$4,true),
              set_config('amana.receipt_token',$5,true),
              set_config('amana.system',$6,true)`,
      [principal.userId ?? "", principal.role ?? "", principal.scopeNodeId ?? "", principal.loginUsername ?? "", principal.receiptToken ?? "", principal.system ? "true" : ""],
    );
  }
  return {
    async exec(sql) { await pg.exec(sql); },
    async query(sql, params) {
      return pg.transaction(async (t) => {
        await applyContext(async (statement, values) => t.query(statement, values as any[]));
        return (await t.query(sql, params as any[])).rows as any[];
      });
    },
    async tx(fn) {
      // PGlite serialises transactions internally.
      return pg.transaction(async (t) => {
        await applyContext(async (statement, values) => t.query(statement, values as any[]));
        return fn({ query: async (s, p) => (await t.query(s, p as any[])).rows as any[] });
      });
    },
  };
}

async function migrate(db: Db) {
  await db.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  const dir = path.join(process.cwd(), "migrations");
  const done = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migrations")).map((r) => r.name));
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    await db.exec(readFileSync(path.join(dir, f), "utf8")); // scripts are idempotent (IF NOT EXISTS)
    await db.query("INSERT INTO schema_migrations(name) VALUES ($1)", [f]);
  }
}

const g = globalThis as unknown as { __amanaDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  if (!g.__amanaDb) {
    g.__amanaDb = (async () => {
      const url = process.env.DATABASE_URL;
      const db = url ? await createPg(url) : await createPglite(process.env.PGLITE_DIR === "memory" ? undefined : (process.env.PGLITE_DIR ?? path.join(process.cwd(), ".data", "pglite")));
      if (!process.env.MIGRATION_DATABASE_URL && process.env.AUTO_MIGRATE !== "false") await migrate(db);
      return db;
    })();
    g.__amanaDb.catch(() => { g.__amanaDb = undefined; });
  }
  return g.__amanaDb;
}

export async function getPrivilegedDb(): Promise<Db> {
  const url = process.env.MIGRATION_DATABASE_URL;
  const db = url ? await createPg(url) : await getDb();
  if (url) await migrate(db);
  return {
    exec: (sql) => db.exec(sql),
    query: (sql, params) => withSystemPrincipal(() => db.query(sql, params)),
    tx: (fn) => withSystemPrincipal(() => db.tx(fn)),
  };
}

async function withSystemPrincipal<T>(run: () => Promise<T>) {
  return withDatabaseContext(async () => {
    setDatabasePrincipal({ system: true });
    return run();
  });
}

export async function runMigrations(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (url) {
    await migrate(await createPg(url));
    return;
  }
  await migrate(await getDb());
}

/** Test helper: fresh in-memory database. */
export async function createMemoryDb(): Promise<Db> {
  const db = await createPglite(undefined);
  await migrate(db);
  return db;
}
