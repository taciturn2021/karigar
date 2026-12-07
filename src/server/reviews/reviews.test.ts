import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Redis } from "ioredis";
import { describe, expect, it } from "vitest";
import { limits } from "../app";
import { createApi } from "../platform/api";
import type { Principal } from "../platform/auth";
import { errNotFound } from "../platform/errors";
import { Media } from "../platform/media";
import { mkUser, testDb, testRedis } from "../testutil";
import { createReviewHandler } from "./http";
import { ReviewsService } from "./service";

// newEnv builds the service on a fresh schema. The jobs module is faked by reading the jobs table.
async function newEnv(redis: Redis | null = null) {
  const db = await testDb();
  const mediaDir = mkdtempSync(path.join(tmpdir(), "reviews-"));
  const created: number[] = [];
  const svc = new ReviewsService({
    db,
    media: new Media(mediaDir),
    redis,
    jobs: {
      forReview: async (jobId) => {
        const { rows } = await db.query("SELECT customer_id, worker_id, status FROM jobs WHERE id = $1", [jobId]);
        if (!rows[0]) throw errNotFound;
        return { customerId: rows[0].customer_id, workerId: rows[0].worker_id, status: rows[0].status };
      },
    },
    onReviewCreated: async (id) => void created.push(id),
  });
  const job = async (customer: number, worker: number, status: string): Promise<number> =>
    (
      await db.query(
        `INSERT INTO jobs (customer_id, worker_id, trade, description, urgency, lat, lng, status)
         VALUES ($1, $2, 'plumber', 'leak', 'now', 33.7, 73.0, $3) RETURNING id`,
        [customer, worker, status],
      )
    ).rows[0].id;
  // review creates a completed job for the worker and a review on it, optionally with tags. A single
  // number gives all three ratings that value; [quality, punctuality, price] gives each.
  const review = async (worker: number, stars: number | [number, number, number], ...tags: string[]): Promise<number> => {
    const c = await mkUser(db, "customer");
    const jid = await job(c, worker, "completed");
    const [quality, punctuality, price] = typeof stars === "number" ? [stars, stars, stars] : stars;
    await svc.create(jid, c, { quality, punctuality, price, body: null, audio_url: null });
    if (tags.length) await svc.setTags(jid, tags);
    return jid;
  };
  // HTTP through the same withApi wrapper the route uses. Tokens are "<userId>:<role>".
  const rdb = await testRedis();
  const authenticate = async (t: string): Promise<Principal> => {
    const [id, role] = t.split(":");
    return { userId: Number(id), role: role as Principal["role"] };
  };
  const route = createApi({ redis: () => rdb, authenticate, perIP: limits.perIP, userLimits: [limits.writes] })(createReviewHandler(svc), { auth: true });
  const post = async (jobId: number, userId: number, role: string, fields: Record<string, string>, audio: boolean) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    if (audio) fd.append("audio", new Blob(["fake-audio"]), "note.webm");
    const res = await route(new Request(`http://x/api/jobs/${jobId}/review`, { method: "POST", body: fd, headers: { Authorization: `Bearer ${userId}:${role}` } }), {
      params: Promise.resolve({ id: String(jobId) }),
    });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) };
  };
  return { db, svc, mediaDir, created, job, review, post, user: (role: string) => mkUser(db, role) };
}

describe("create", () => {
  it("POST /api/jobs/{id}/review", async () => {
    const e = await newEnv();
    const c = await e.user("customer");
    const w = await e.user("worker");
    const jid = await e.job(c, w, "completed");
    const res = await e.post(jid, c, "customer", { quality: "5", punctuality: "4", price: "5", body: "  Great work  " }, true);
    expect(res.status, res.text).toBe(201);
    // The overall rating is the average of the three, one decimal: 14 / 3 = 4.67 -> 4.7.
    expect(res.body).toMatchObject({ job_id: jid, rating: 4.7, quality: 5, punctuality: 4, price: 5, body: "Great work", tags: [] });
    expect(Object.keys(res.body)).toEqual(["job_id", "rating", "quality", "punctuality", "price", "body", "audio_url", "tags", "created_at"]);
    expect(res.text).toContain(`"tags":[]`);
    expect(existsSync(new Media(e.mediaDir).path(res.body.audio_url))).toBe(true);
    expect(e.created).toEqual([jid]);
  });

  it("errors", async () => {
    const e = await newEnv();
    const c = await e.user("customer");
    const w = await e.user("worker");
    const stranger = await e.user("customer");
    const open = await e.job(c, w, "in_progress");
    const done = await e.job(c, w, "completed");
    const ok = { quality: "4", punctuality: "4", price: "4" };
    const check = async (name: string, p: ReturnType<typeof e.post>, status: number, code = "") => {
      const res = await p;
      expect(res.status, `${name}: ${res.text}`).toBe(status);
      if (code) expect(res.body.error, name).toBe(code);
    };
    await check("not completed", e.post(open, c, "customer", ok, false), 409, "job_not_completed");
    await check("worker", e.post(done, w, "worker", ok, false), 403, "forbidden");
    await check("stranger", e.post(done, stranger, "customer", ok, false), 404, "not_found");
    await check("missing job", e.post(99999, c, "customer", ok, false), 404, "not_found");
    // Each of the three is required and must be a whole number from 1 to 5.
    for (const k of ["quality", "punctuality", "price"]) {
      for (const r of ["0", "6", "x", "", "4.5", "-1"]) {
        const res = await e.post(done, c, "customer", { ...ok, [k]: r }, false);
        expect(res.status, `${k} ${r}: ${res.text}`).toBe(400);
        expect(res.body.message, `${k} ${r}`).toContain(k);
      }
      const missing = Object.fromEntries(Object.entries(ok).filter(([name]) => name !== k));
      await check("no " + k, e.post(done, c, "customer", missing, false), 400, "bad_request");
    }
    await check("old single rating", e.post(done, c, "customer", { rating: "5" }, false), 400, "bad_request");
    await check("long body", e.post(done, c, "customer", { ...ok, body: "a".repeat(2001) }, false), 400, "bad_request");
    await check("first", e.post(done, c, "customer", { quality: " +4 ", punctuality: "3", price: "5" }, false), 201);
    await check("second", e.post(done, c, "customer", ok, true), 409, "already_reviewed");
    expect(e.created).toEqual([done]);
    // The failed second upload must not leave a file behind.
    const dir = path.join(e.mediaDir, "audio");
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  });
});

describe("stats", () => {
  it("aggregates, leaving out abusive reviews", async () => {
    const e = await newEnv();
    const w1 = await e.user("worker");
    const w2 = await e.user("worker");
    const w3 = await e.user("worker");
    await e.review(w1, 5, "on_time", "polite");
    await e.review(w1, 4, "on_time", "fair_price");
    await e.review(w1, 4, "on_time", "clean_work", "polite");
    await e.review(w1, 1, "abusive_or_spam", "on_time"); // excluded entirely
    await e.review(w2, 3);
    const st = await e.svc.stats([w1, w2, w3]);
    expect(st.has(w3)).toBe(false);
    expect(st.size).toBe(2);
    // on_time x3, polite x2, then clean_work/fair_price by name; limit 4.
    expect(st.get(w1)).toEqual({
      ratingAvg: 4.3, ratingParts: { quality: 4.3, punctuality: 4.3, price: 4.3 }, jobsDone: 0, tags: ["on_time", "polite", "clean_work", "fair_price"],
    });
    expect(st.get(w2)).toEqual({ ratingAvg: 3, ratingParts: { quality: 3, punctuality: 3, price: 3 }, jobsDone: 0, tags: [] });
    expect(await e.svc.stats([])).toEqual(new Map());
  });

  it("tag limit", async () => {
    const e = await newEnv();
    const w = await e.user("worker");
    await e.review(w, 5, "on_time", "fair_price", "clean_work", "polite");
    await e.review(w, 5, "polite");
    expect((await e.svc.stats([w])).get(w)!.tags).toEqual(["polite", "clean_work", "fair_price", "on_time"]);
  });
});

describe("three ratings", () => {
  it("rating_avg is the mean of the overall ratings; each part has its own mean", async () => {
    const e = await newEnv();
    const w = await e.user("worker");
    await e.review(w, [5, 4, 3]); // overall 4
    await e.review(w, [4, 2, 5]); // overall 3.7
    await e.review(w, [5, 5, 4]); // overall 4.7
    await e.review(w, [1, 1, 1], "abusive_or_spam"); // left out
    expect((await e.svc.stats([w])).get(w)).toMatchObject({
      // (12 + 11 + 14) / 9 = 4.11; quality 14/3, punctuality 11/3, price 12/3
      ratingAvg: 4.1,
      ratingParts: { quality: 4.7, punctuality: 3.7, price: 4 },
    });
    const got = await e.svc.forWorker(w);
    expect(got.map((r) => [r.rating, r.quality, r.punctuality, r.price]).sort()).toEqual([[3.7, 4, 2, 5], [4, 5, 4, 3], [4.7, 5, 5, 4]]);
  });

  it("the database refuses ratings outside 1 to 5", async () => {
    const e = await newEnv();
    const jid = await e.job(await e.user("customer"), await e.user("worker"), "completed");
    await expect(e.db.query("INSERT INTO reviews (job_id, quality, punctuality, price) VALUES ($1, 5, 0, 5)", [jid])).rejects.toThrow(/punctuality/);
    await expect(e.db.query("INSERT INTO reviews (job_id, quality, punctuality, price) VALUES ($1, 6, 5, 5)", [jid])).rejects.toThrow(/quality/);
  });
});

describe("reads for other modules and the queue", () => {
  it("forWorker: 20 newest, no abusive ones", async () => {
    const e = await newEnv();
    const w = await e.user("worker");
    const other = await e.user("worker");
    const jobs: number[] = [];
    for (let i = 0; i < 22; i++) jobs.push(await e.review(w, 5));
    const spam = await e.review(w, 1, "abusive_or_spam");
    await e.review(other, 2);
    // Make ordering explicit: later job id = newer.
    for (const [i, id] of [...jobs, spam].entries()) {
      await e.db.query("UPDATE reviews SET created_at = now() - make_interval(secs => $2) WHERE job_id = $1", [id, 100 - i]);
    }
    const got = await e.svc.forWorker(w);
    expect(got).toHaveLength(20);
    expect([got[0].job_id, got[19].job_id]).toEqual([jobs[21], jobs[2]]);
    expect(got.some((r) => r.job_id === spam)).toBe(false);
    expect(got.every((r) => Array.isArray(r.tags) && r.created_at.endsWith("Z"))).toBe(true);
    expect(await e.svc.forWorker(await e.user("worker"))).toEqual([]);
  });

  it("reviewed", async () => {
    const e = await newEnv();
    const w = await e.user("worker");
    const a = await e.review(w, 5);
    const b = await e.job(await e.user("customer"), w, "completed");
    expect(await e.svc.reviewed([a, b])).toEqual(new Set([a]));
  });

  it("setTags", async () => {
    const e = await newEnv();
    const w = await e.user("worker");
    const jid = await e.review(w, 4);
    await e.svc.setTags(jid, ["polite", "bogus", "polite", "on_time", ""]);
    expect((await e.svc.stats([w])).get(w)!.tags).toEqual(["on_time", "polite"]);
    expect((await e.svc.forWorker(w))[0].tags).toEqual(["polite", "on_time"]);
    await e.svc.setTags(jid, ["bogus"]);
    expect((await e.svc.forWorker(w))[0].tags).toEqual([]);
    const unreviewed = await e.job(await e.user("customer"), w, "completed");
    await expect(e.svc.setTags(unreviewed, ["polite"])).rejects.toBe(errNotFound);
  });

  it("byJob", async () => {
    const e = await newEnv();
    const w = await e.user("worker");
    const jid = await e.review(w, [4, 5, 4], "polite");
    expect(await e.svc.byJob(jid)).toMatchObject({ job_id: jid, rating: 4.3, quality: 4, punctuality: 5, price: 4, tags: ["polite"] });
    await expect(e.svc.byJob(999999)).rejects.toBe(errNotFound);
  });
});

// Stats are served from Redis until a review is saved through the service, which invalidates them.
describe("stats cache", () => {
  it("caches under rstats:<worker> and invalidates on a new review", async () => {
    const rdb = await testRedis();
    const e = await newEnv(rdb);
    const w = await e.user("worker");
    await rdb.del(`rstats:${w}`); // ids restart per test schema; clear anything stale
    await e.review(w, 5);
    const avg = async () => (await e.svc.stats([w])).get(w)!.ratingAvg;
    expect(await avg()).toBe(5);
    expect(await rdb.get(`rstats:${w}`)).toBe(`{"rating_avg":5,"parts":{"quality":5,"punctuality":5,"price":5}}`); // the cached format
    const ttl = await rdb.ttl(`rstats:${w}`);
    expect(ttl > 590 && ttl <= 600).toBe(true);

    // A review written behind the service's back is not seen: proof the cache is used.
    const jid = await e.job(await e.user("customer"), w, "completed");
    await e.db.query("INSERT INTO reviews (job_id, quality, punctuality, price) VALUES ($1, 1, 1, 1)", [jid]);
    expect(await avg()).toBe(5);

    // Saving a review through the service invalidates: (5 + 1 + 3) / 3 = 3, parts included.
    await e.review(w, [3, 4, 2]);
    expect(await avg()).toBe(3);
    expect((await e.svc.stats([w])).get(w)!.ratingParts).toEqual({ quality: 3, punctuality: 3.3, price: 2.7 });

    // "No reviews" is cached too and served without error.
    const none = await e.user("worker");
    await rdb.del(`rstats:${none}`);
    for (let i = 0; i < 2; i++) expect((await e.svc.stats([none])).size).toBe(0);
    expect(await rdb.get(`rstats:${none}`)).toBe(`{"none":true}`);

    // Cached values with only some fields read the same.
    await rdb.set(`rstats:${none}`, `{"rating_avg":4.5,"tags":["polite"]}`);
    expect((await e.svc.stats([none])).get(none)).toEqual({ ratingAvg: 4.5, ratingParts: null, jobsDone: 0, tags: ["polite"] });
  });
});
