import pg from "pg";
import { describe, expect, it } from "vitest";
import { testDb, testRedis } from "../testutil";
import { healthz } from "./health";
import { newRedis } from "./redis";

describe("healthz", () => {
  it("200 when both are up, 503 when either is down", async () => {
    const pool = await testDb();
    const rdb = await testRedis();
    const deadPg = new pg.Pool({ connectionString: "postgres://x:x@127.0.0.1:1/x", connectionTimeoutMillis: 1000 });
    const deadRedis = newRedis("127.0.0.1:1");
    try {
      for (const [name, db, r, status, body] of [
        ["all up", pool, rdb, 200, { postgres: true, redis: true }],
        ["postgres down", deadPg, rdb, 503, { postgres: false, redis: true }],
        ["redis down", pool, deadRedis, 503, { postgres: true, redis: false }],
      ] as const) {
        const res = await healthz(db, r);
        expect(res.status, name).toBe(status);
        expect(await res.text(), name).toBe(JSON.stringify(body) + "\n");
      }
    } finally {
      await deadPg.end();
      deadRedis.disconnect();
    }
  });
});
