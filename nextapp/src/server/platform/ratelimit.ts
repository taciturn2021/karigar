import type { Redis } from "ioredis";
import type { Principal } from "./auth";

// Limit is a token bucket: up to n requests at once, refilled at n per perMs.
// {n: 20, perMs: 60_000} allows a burst of 20, then one every 3 seconds.
export type Limit = { n: number; perMs: number };

// The bucket update is atomic in Redis and uses Redis' clock, so every app instance shares one
// bucket per key. KEYS[1] bucket; ARGV[1] refill rate in tokens per ms; ARGV[2] burst.
// Returns {allowed (1/0), ms until the next token}. Same script as the Go backend.
const tokenBucket = `
local rate, burst = tonumber(ARGV[1]), tonumber(ARGV[2])
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local b = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens, ts = tonumber(b[1]), tonumber(b[2])
if tokens == nil then tokens, ts = burst, now end
tokens = math.min(burst, tokens + math.max(0, now - ts) * rate)
local ok, wait = 0, 0
if tokens >= 1 then
  tokens, ok = tokens - 1, 1
else
  wait = math.ceil((1 - tokens) / rate)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(burst / rate) + 1000)
return {ok, wait}
`;

// allow takes one token from the bucket rl:<name>:<key>. Redis errors fail open (allowed) so a
// Redis outage never takes the API down; they are logged.
export async function allow(
  rdb: Redis,
  name: string,
  key: string,
  l: Limit,
): Promise<{ ok: boolean; retryAfterMs: number }> {
  try {
    const res = (await rdb.eval(tokenBucket, 1, `rl:${name}:${key}`, l.n / l.perMs, l.n)) as number[];
    if (!Array.isArray(res) || res.length !== 2) throw new Error(`unexpected reply ${String(res)}`);
    return { ok: res[0] === 1, retryAfterMs: res[1] };
  } catch (err) {
    console.error(`ratelimit ${name}:`, err instanceof Error ? err.message : err);
    return { ok: true, retryAfterMs: 0 };
  }
}

// Limiter names a bucket, its limit, and how a request is keyed. key returns "" to skip the
// limit for that request. principal is null on routes without authentication.
export type Limiter = {
  name: string;
  limit: Limit;
  key: (req: Request, principal: Principal | null) => string;
};

// clientIP is the caller's address. Production sits behind a Cloudflare tunnel, which sets
// CF-Connecting-IP and overwrites any client-sent value. Without it (local dev) the socket
// address is used: Next.js puts it in X-Forwarded-For when the client did not send that header
// (route handlers cannot see the socket directly).
export function clientIP(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip");
  if (cf) return cf;
  const xff = req.headers.get("x-forwarded-for") ?? "";
  const ip = xff.split(",").pop()?.trim() ?? "";
  return ip.startsWith("::ffff:") ? ip.slice(7) : ip;
}

// userKey keys a limit by the signed-in user ("" when there is none, which skips the limit).
export const userKey = (_req: Request, p: Principal | null) => (p ? String(p.userId) : "");

// writesOnly applies key to state-changing requests and skips reads.
export const writesOnly =
  (key: Limiter["key"]): Limiter["key"] =>
  (req, p) =>
    ["GET", "HEAD", "OPTIONS"].includes(req.method) ? "" : key(req, p);
