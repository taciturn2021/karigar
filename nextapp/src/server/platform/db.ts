import pg from "pg";
import { config } from "./config";

// BIGINT (ids, counts) comes back as a JS number, like Go's int64 in JSON. Ids stay far below 2^53.
pg.types.setTypeParser(pg.types.builtins.INT8, Number);

const g = globalThis as unknown as { __rrPool?: pg.Pool };

// db is the process-wide Postgres pool, created on first use. It is kept on globalThis so
// Next.js dev hot reloads reuse it instead of opening a new pool per reload.
export function db(): pg.Pool {
  if (!g.__rrPool) {
    g.__rrPool = new pg.Pool({ connectionString: config().databaseUrl, connectionTimeoutMillis: 5000 });
    // An idle client losing its connection must not crash the process.
    g.__rrPool.on("error", (err) => console.error("postgres pool:", err.message));
  }
  return g.__rrPool;
}
