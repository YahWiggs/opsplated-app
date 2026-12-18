import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { randomUUID } from "node:crypto";
import { createDb, Db } from "@/db/client";
import { user } from "@/db/schema";
import type { Storage } from "@/server/storage";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://opsplated:opsplated@localhost:5432/opsplated_test";

export async function freshDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const { db, pool } = createDb(TEST_DATABASE_URL);
  await db.execute(sql`drop schema if exists public cascade`);
  await db.execute(sql`drop schema if exists drizzle cascade`);
  await db.execute(sql`create schema public`);
  await db.execute(sql`create extension if not exists btree_gist`);
  await migrate(db, { migrationsFolder: "./drizzle" });
  return { db, close: () => pool.end() };
}

export class MemoryStorage implements Storage {
  files = new Map<string, Uint8Array>();
  async put(key: string, bytes: Uint8Array) {
    if (this.files.has(key)) throw new Error("exists");
    this.files.set(key, bytes);
  }
  async get(key: string) {
    const f = this.files.get(key);
    if (!f) throw new Error("missing");
    return f;
  }
  async signedUrl(key: string) {
    return `memory://${key}`;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}

export async function createUser(db: Db, name: string) {
  const id = randomUUID();
  await db.insert(user).values({ id, name, email: `${id}@example.test`, emailVerified: true });
  return id;
}
