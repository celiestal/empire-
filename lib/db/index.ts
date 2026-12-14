import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool, type PoolClient, type QueryResultRow } from "pg";

let pool: Pool | null = null;

export function databaseUrl(): string | undefined {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || undefined;
}

export function getPool(): Pool {
  if (pool) return pool;
  const url = databaseUrl();
  if (!url) throw new Error("DATABASE_URL is not set. The app needs Postgres to store opportunities.");
  pool = new Pool({
    connectionString: url,
    max: 5,
    ssl: /sslmode=require/.test(url) ? { rejectUnauthorized: false } : undefined,
  });
  return pool;
}

/** For tests: point the module at a specific pool. */
export function setPool(p: Pool | null) {
  pool = p;
}

export async function q<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await getPool().query<T>(sql, params);
  return res.rows;
}

export async function q1<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(sql, params);
  return rows[0] ?? null;
}

export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

const MIGRATIONS_DIR = path.join(process.cwd(), "lib", "db", "migrations");

/** Applies every migration file not yet recorded. Safe to call on each boot. */
export async function migrate(): Promise<string[]> {
  const p = getPool();
  await p.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await p.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name));
  const applied: string[] = [];
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(file)) continue;
    const sql = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    await tx(async (c) => {
      await c.query(sql);
      await c.query("insert into schema_migrations (name) values ($1)", [file]);
    });
    applied.push(file);
  }
  return applied;
}

let migrated: Promise<unknown> | null = null;
/** Runs migrations once per process before the first query that needs them. */
export function ensureMigrated(): Promise<unknown> {
  migrated ??= migrate().catch((e) => {
    migrated = null;
    throw e;
  });
  return migrated;
}
