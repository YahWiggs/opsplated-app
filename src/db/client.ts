import { drizzle, NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

const globalForDb = globalThis as unknown as { __opsplatedPool?: Pool; __opsplatedDb?: Db };

export function createDb(url: string): { db: Db; pool: Pool } {
  const pool = new Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX ?? 10) });
  return { db: drizzle(pool, { schema }), pool };
}

/** Process-wide database handle. Reads DATABASE_URL. */
export function getDb(): Db {
  if (!globalForDb.__opsplatedDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set. Copy .env.example to .env.local and fill it in.");
    const { db, pool } = createDb(url);
    globalForDb.__opsplatedPool = pool;
    globalForDb.__opsplatedDb = db;
  }
  return globalForDb.__opsplatedDb;
}
