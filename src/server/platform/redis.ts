import { Redis, type RedisOptions } from "ioredis";
import { config } from "./config";

// newRedis connects to addr ("host:port"). Commands fail within 2 s while Redis is down instead
// of queueing forever, so the rate limiter can fail open and healthz can report false.
// extra overrides those defaults (the queue consumer needs blocking commands without a timeout).
export function newRedis(addr: string, password = "", db = 0, extra: RedisOptions = {}): Redis {
  const i = addr.lastIndexOf(":");
  const host = i > 0 ? addr.slice(0, i) : addr;
  const port = i > 0 ? Number(addr.slice(i + 1)) : 6379;
  const r = new Redis({
    host,
    port,
    password: password || undefined,
    db,
    connectTimeout: 2000,
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
    ...extra,
  });
  r.on("error", (err) => console.error("redis:", err.message));
  return r;
}

const g = globalThis as unknown as { __karigarRedis?: Redis };

// redis is the process-wide client, created on first use and kept across dev hot reloads.
export function redis(): Redis {
  if (!g.__karigarRedis) {
    const c = config();
    g.__karigarRedis = newRedis(c.redisAddr, c.redisPassword);
  }
  return g.__karigarRedis;
}
