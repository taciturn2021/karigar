import type { Redis } from "ioredis";
import type pg from "pg";
import { json } from "./errors";

// ping resolves true if fn succeeds within 2 seconds.
async function ping(fn: () => Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => (timer = setTimeout(resolve, 2000, false)));
  try {
    return await Promise.race([fn().then(() => true, () => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// healthz answers {"postgres": bool, "redis": bool}: 200 when both are up, 503 otherwise.
export async function healthz(pool: pg.Pool, rdb: Redis): Promise<Response> {
  const [postgres, redis] = await Promise.all([ping(() => pool.query("SELECT 1")), ping(() => rdb.ping())]);
  return json(postgres && redis ? 200 : 503, { postgres, redis });
}
