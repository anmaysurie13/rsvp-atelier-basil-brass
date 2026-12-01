import fs from "fs";
import path from "path";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Queryable {
  query<T = any>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
}

let current: Db | null = null;
let migrated: Promise<void> | null = null;

export function setDb(db: Db | null) {
  current = db;
  migrated = null;
}

export function isDbConfigured() {
  return Boolean(current || process.env.DATABASE_URL);
}

export function schemaSql(): string {
  return fs.readFileSync(path.join(process.cwd(), "migrations", "001_init.sql"), "utf8");
}

async function createPgDb(url: string): Promise<Db> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 5, idleTimeoutMillis: 10_000 });
  return {
    query: (text, params) => pool.query(text, params as any[]) as any,
    exec: async (sql) => {
      await pool.query(sql);
    },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const res = await fn({ query: (t, p) => client.query(t, p as any[]) as any });
        await client.query("COMMIT");
        return res;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

export async function getDb(): Promise<Db> {
  if (!current) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new DbNotConfiguredError();
    current = await createPgDb(url);
  }
  if (!migrated) {
    const db = current;
    migrated = db.exec(schemaSql()).catch((e) => {
      migrated = null;
      throw e;
    });
  }
  await migrated;
  return current;
}

export class DbNotConfiguredError extends Error {
  constructor() {
    super("DATABASE_URL is not configured. Add a Neon connection string to the environment.");
  }
}
