import type { Redis } from "ioredis";
import { describe, expect, it } from "vitest";
import { testRedis } from "../testutil";
import { createApi } from "./api";
import { clientIP, userKey, writesOnly, type Limit, type Limiter } from "./ratelimit";
import { newRedis } from "./redis";

// limited is a route whose only limit is keyed by the K header.
function limited(rdb: Redis, limit: Limit) {
  const skip: Limiter = { name: "none", limit, key: () => "" };
  const withApi = createApi({ redis: () => rdb, authenticate: async () => ({ userId: 0, role: "customer" }), perIP: skip, userLimits: [] });
  const test: Limiter = { name: "test", limit, key: (req) => req.headers.get("K") ?? "" };
  return withApi(() => new Response(null, { status: 200 }), { limits: [test] });
}

const call = (h: ReturnType<typeof limited>, k: string) => h(new Request("http://x/", { method: "POST", headers: { K: k } }));
const unique = (p: string) => `${p}-${Date.now()}-${Math.random()}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("rate limit", () => {
  it("allows the burst, then 429 with Retry-After", async () => {
    const rdb = await testRedis();
    const key = unique("burst");
    const h = limited(rdb, { n: 3, perMs: 60_000 }); // burst 3, one token every 20 s
    for (let i = 0; i < 3; i++) expect((await call(h, key)).status).toBe(200);
    const res = await call(h, key);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited", message: "too many requests, try again shortly" });
    const ra = Number(res.headers.get("Retry-After"));
    expect(ra).toBeGreaterThanOrEqual(1);
    expect(ra).toBeLessThanOrEqual(20);
    expect((await call(h, key + "-other")).status).toBe(200);
    expect((await call(h, "")).status).toBe(200); // empty key skips limiting
    const ttl = await rdb.pttl(`rl:test:${key}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(61_000);
  });

  it("refills", async () => {
    const rdb = await testRedis();
    const key = unique("refill");
    const h = limited(rdb, { n: 2, perMs: 2000 }); // one token a second
    await call(h, key);
    await call(h, key);
    expect((await call(h, key)).status).toBe(429);
    await sleep(1100);
    expect((await call(h, key)).status).toBe(200);
    expect((await call(h, key)).status).toBe(429); // only one token refilled
  });

  it("never allows more than the burst under concurrency", async () => {
    const rdb = await testRedis();
    const key = unique("conc");
    const h = limited(rdb, { n: 10, perMs: 3_600_000 });
    const codes = await Promise.all(Array.from({ length: 50 }, () => call(h, key).then((r) => r.status)));
    expect(codes.filter((c) => c === 200)).toHaveLength(10);
  });

  it("fails open when Redis is down", async () => {
    const dead = newRedis("127.0.0.1:1");
    dead.on("error", () => {}); // expected connection errors
    try {
      expect((await call(limited(dead, { n: 1, perMs: 60_000 }), "k")).status).toBe(200);
    } finally {
      dead.disconnect();
    }
  });
});

describe("keys", () => {
  it("client ip and user keys", () => {
    const r = new Request("http://x/", { headers: { "X-Forwarded-For": "::ffff:10.0.0.5" } });
    expect(clientIP(r)).toBe("10.0.0.5");
    r.headers.set("CF-Connecting-IP", "203.0.113.9");
    expect(clientIP(r)).toBe("203.0.113.9");
    expect(writesOnly(clientIP)(r, null)).toBe(""); // GET skips a writes-only limit
    const w = new Request("http://x/", { method: "POST" });
    expect(userKey(w, null)).toBe("");
    expect(writesOnly(userKey)(w, { userId: 7, role: "customer" })).toBe("7");
  });
});
