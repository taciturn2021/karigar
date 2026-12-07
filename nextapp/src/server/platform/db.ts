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

// withTx runs fn inside BEGIN ... COMMIT on one pooled client, like pgx.BeginFunc: any error from
// fn (or from COMMIT) rolls back and is rethrown. The client is always released; one whose
// ROLLBACK failed is discarded rather than returned to the pool.
export async function withTx<T>(pool: pg.Pool, fn: (tx: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch((e: Error) => (broken = e));
    throw err;
  } finally {
    client.release(broken);
  }
}
