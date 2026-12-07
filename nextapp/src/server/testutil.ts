// Test helpers: a fresh Postgres schema per test and a Redis client per test file, on the real
// databases started by scripts/test-local.sh (TEST_DATABASE_URL, TEST_REDIS_ADDR).
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { onTestFinished } from "vitest";
import type { Redis } from "ioredis";
import "./platform/db"; // installs the BIGINT -> number parser
import { newRedis } from "./platform/redis";

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set: run the tests with scripts/test-local.sh`);
  return v;
}

const schemaSQL = () => readFileSync(new URL("../../../backend/db/schema.sql", import.meta.url), "utf8");

// testDb returns a pool whose search_path is a new schema loaded from backend/db/schema.sql.
// The schema is dropped when the test ends.
export async function testDb(): Promise<pg.Pool> {
  const url = need("TEST_DATABASE_URL");
  const schema = "t_" + randomBytes(6).toString("hex");
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  await pool.query(schemaSQL()); // no parameters: the simple protocol runs every statement
  onTestFinished(async () => {
    await pool.end();
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    await c.query(`DROP SCHEMA ${schema} CASCADE`);
    await c.end();
  });
  return pool;
}

let flushed = false;

// testRedis returns a client on its own logical DB (1-15) per Vitest worker, so test files running
// in parallel never see (or flush) each other's keys. The DB is flushed once at the start of each
// file. ponytail: more than 15 parallel workers would share DBs; cap --maxWorkers if that happens.
export async function testRedis(): Promise<Redis> {
  const addr = need("TEST_REDIS_ADDR");
  const worker = Number(process.env.VITEST_POOL_ID ?? 1);
  const rdb = newRedis(addr, "", 1 + ((worker - 1) % 15));
  await rdb.ping();
  if (!flushed) {
    flushed = true;
    await rdb.flushdb();
  }
  onTestFinished(() => void rdb.quit());
  return rdb;
}
