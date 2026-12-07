// Test helpers: a fresh Postgres schema per test and a Redis client per test file, on the real
// databases started by scripts/test-local.sh (TEST_DATABASE_URL, TEST_REDIS_ADDR).
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { onTestFinished } from "vitest";
import type { Redis } from "ioredis";
import { ApiError } from "./platform/errors";
import "./platform/db"; // installs the BIGINT -> number parser
import { newRedis } from "./platform/redis";

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set: run the tests with scripts/test-local.sh`);
  return v;
}

const schemaSQL = () => readFileSync(new URL("../../db/schema.sql", import.meta.url), "utf8");

// newSchema creates a Postgres schema loaded from db/schema.sql and returns a connection
// string whose search_path is that schema, and a function that drops it.
export async function newSchema(): Promise<{ url: string; drop: () => Promise<void> }> {
  const base = need("TEST_DATABASE_URL");
  const schema = "t_" + randomBytes(6).toString("hex");
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.query(`SET search_path = ${schema}`);
  await admin.query(schemaSQL()); // no parameters: the simple protocol runs every statement
  await admin.end();
  const url = new URL(base);
  url.searchParams.set("options", `-c search_path=${schema}`);
  const drop = async () => {
    const c = new pg.Client({ connectionString: base });
    await c.connect();
    await c.query(`DROP SCHEMA ${schema} CASCADE`);
    await c.end();
  };
  return { url: url.toString(), drop };
}

// testDb returns a pool on a new schema (see newSchema), dropped when the test ends.
export async function testDb(): Promise<pg.Pool> {
  const { url, drop } = await newSchema();
  const pool = new pg.Pool({ connectionString: url });
  onTestFinished(async () => {
    await pool.end();
    await drop();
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

// Empty stand-ins for the other modules: no review stats,
// no reviews, no price range, nobody verified, no admins.
export const noStats = async () => new Map<number, never>();
export const noReviews = async (): Promise<[]> => [];
export const noPriceRange = async (): Promise<null> => null;
export const noneVerified = async () => new Set<number>();
export const noAdmins = async (): Promise<number[]> => [];

// Row helpers shared by the jobs and reviews tests.
let n = 0;

// mkUser inserts a user with a unique firebase_uid.
export async function mkUser(db: pg.Pool, role: string): Promise<number> {
  n++;
  const { rows } = await db.query("INSERT INTO users (firebase_uid, role) VALUES ($1, $2) RETURNING id", [`${role}-${n}-${Math.random()}`, role]);
  return rows[0].id;
}

export async function mkJob(db: pg.Pool, customer: number, worker: number): Promise<number> {
  const { rows } = await db.query(
    `INSERT INTO jobs (customer_id, worker_id, trade, description, urgency, lat, lng)
     VALUES ($1, $2, 'plumber', 'leaking tap', 'now', 33.7, 73.0) RETURNING id`,
    [customer, worker],
  );
  return rows[0].id;
}

export async function mkOffer(db: pg.Pool, job: number, sender: number, price: number): Promise<number> {
  const { rows } = await db.query(
    `INSERT INTO messages (job_id, sender_id, kind, offer_price, offer_status) VALUES ($1, $2, 'offer', $3, 'pending') RETURNING id`,
    [job, sender, price],
  );
  return rows[0].id;
}

// code settles p and returns "" on success, the API error code, or "unexpected: ..." for anything else.
export async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "";
  } catch (err) {
    return err instanceof ApiError ? err.code : `unexpected: ${String(err)}`;
  }
}

export async function offerStatus(db: pg.Pool, id: number): Promise<string> {
  return (await db.query("SELECT offer_status FROM messages WHERE id = $1", [id])).rows[0].offer_status;
}


// matchRoute matches a path like "/api/jobs/7/status" against a pattern like "/api/jobs/:id/status"
// and returns the parameters, or null.
export function matchRoute(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split("/");
  const got = path.split("/");
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (const [i, w] of want.entries()) {
    if (w.startsWith(":")) params[w.slice(1)] = decodeURIComponent(got[i]);
    else if (w !== got[i]) return null;
  }
  return params;
}
