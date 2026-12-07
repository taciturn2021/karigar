import type { Redis } from "ioredis";
import type pg from "pg";
import { badRequest, conflict, errForbidden, errNotFound } from "../platform/errors";
import type { Media } from "../platform/media";
import type { RatingParts, Review, Stats } from "../workers/service";

// Reviews: one review per completed job, written by the customer, with three star ratings
// (quality, punctuality, price); the overall rating is their average. Owns table reviews. Other
// modules use it only through ReviewsService.

const tagAbusive = "abusive_or_spam";
const maxBody = 2000;
const maxStatsTags = 4;
const statsTTLSeconds = 10 * 60;

// allowedTags are the review tags (docs/2-TRD.md).
const allowedTags = ["on_time", "fair_price", "clean_work", "polite", tagAbusive];

export type ReviewInput = RatingParts & { body: string | null; audio_url: string | null };

// The three star ratings, in the order they are stored and shown.
export const ratingParts = ["quality", "punctuality", "price"] as const;

const round1 = (v: number) => Math.round(v * 10) / 10;
// overall is the review's rating: the average of its three parts, one decimal.
export const overall = (r: RatingParts) => round1((r.quality + r.punctuality + r.price) / 3);

// ReviewsDeps are injected so this module never imports the other modules (workers only for types).
export type ReviewsDeps = {
  db: pg.Pool;
  media: Media;
  redis: Redis | null; // stats cache; null = no cache
  // The jobs module answers who the parties are and the status; reviews never reads jobs for authorization.
  jobs: { forReview(jobId: number): Promise<{ customerId: number; workerId: number; status: string }> };
  onReviewCreated: ((jobId: number) => Promise<void>) | null; // queue: AI tags + trust summary
};

// The JSON cached in Redis per worker: {"none":true} marks
// "this worker has no reviews"; empty fields are left out.
type CachedStats = { none?: boolean; rating_avg?: number; parts?: RatingParts; tags?: string[] };

const statsKey = (workerId: number) => `rstats:${workerId}`;

const reviewCols = "r.job_id, r.quality, r.punctuality, r.price, r.body, r.audio_url, r.tags, r.created_at";
type ReviewRow = Omit<Review, "rating" | "created_at"> & { created_at: Date };
// toReview builds the API shape, keys in the documented order.
const toReview = (r: ReviewRow): Review => ({
  job_id: r.job_id,
  rating: overall(r),
  quality: r.quality,
  punctuality: r.punctuality,
  price: r.price,
  body: r.body,
  audio_url: r.audio_url,
  tags: r.tags,
  created_at: r.created_at.toISOString(),
});

export class ReviewsService {
  constructor(private readonly d: ReviewsDeps) {}

  get media(): Media {
    return this.d.media;
  }

  // create saves the customer's review of a completed job.
  async create(jobId: number, userId: number, inp: ReviewInput): Promise<Review> {
    const { customerId, workerId, status } = await this.d.jobs.forReview(jobId);
    if (userId !== customerId) throw userId === workerId ? errForbidden : errNotFound;
    if (status !== "completed") throw conflict("job_not_completed", "the job must be completed before it can be reviewed");
    for (const k of ratingParts) if (!Number.isInteger(inp[k]) || inp[k] < 1 || inp[k] > 5) throw badRequest(`${k} must be 1 to 5`);
    let body: string | null = null;
    if (inp.body !== null) {
      const b = inp.body.trim();
      if (b !== "") {
        if ([...b].length > maxBody) throw badRequest("body is too long (max 2000 characters)");
        body = b;
      }
    }
    let created: Date;
    try {
      const { rows } = await this.d.db.query<{ created_at: Date }>(
        `INSERT INTO reviews (job_id, quality, punctuality, price, body, audio_url, tags) VALUES ($1, $2, $3, $4, $5, $6, '{}') RETURNING created_at`,
        [jobId, inp.quality, inp.punctuality, inp.price, body, inp.audio_url],
      );
      created = rows[0].created_at;
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw conflict("already_reviewed", "this job has already been reviewed");
      throw err;
    }
    await this.invalidate(workerId);
    await this.d.onReviewCreated?.(jobId);
    const { quality, punctuality, price } = inp;
    return toReview({ job_id: jobId, quality, punctuality, price, body, audio_url: inp.audio_url, tags: [], created_at: created });
  }

  // stats returns review aggregates per worker. Workers without reviews are absent; jobsDone is left 0.
  async stats(workerIds: number[]): Promise<Map<number, Stats>> {
    const out = new Map<number, Stats>();
    if (workerIds.length === 0) return out;
    const ids = [...new Set(workerIds)].sort((a, b) => a - b);

    // Cache lookup; any Redis problem just means everything is a miss.
    let miss = ids;
    const rdb = this.d.redis;
    if (rdb) {
      try {
        const vals = await rdb.mget(...ids.map(statsKey));
        if (vals.length === ids.length) {
          miss = [];
          vals.forEach((v, i) => {
            let c: CachedStats;
            try {
              c = (JSON.parse(v ?? "") as CachedStats | null) ?? {};
            } catch {
              miss.push(ids[i]);
              return;
            }
            if (!c.none) out.set(ids[i], { ratingAvg: c.rating_avg ?? null, ratingParts: c.parts ?? null, jobsDone: 0, tags: c.tags ?? [] });
          });
        }
      } catch {
        miss = ids;
      }
    }
    if (miss.length === 0) return out;

    const computed = await this.computeStats(miss);
    for (const [id, st] of computed) out.set(id, st);

    if (rdb) {
      const pipe = rdb.pipeline();
      for (const id of miss) {
        const st = computed.get(id);
        const c: CachedStats = st
          ? { rating_avg: st.ratingAvg ?? undefined, parts: st.ratingParts ?? undefined, tags: st.tags.length ? st.tags : undefined }
          : { none: true };
        pipe.set(statsKey(id), JSON.stringify(c), "EX", statsTTLSeconds);
      }
      await pipe.exec().catch(() => {}); // best effort
    }
    return out;
  }

  // computeStats aggregates from one query over all reviews of the given workers. Abusive reviews
  // are left out entirely. ratingAvg is the mean of the reviews' overall ratings (the mean of the
  // three parts' means), ratingParts the mean of each part.
  private async computeStats(workerIds: number[]): Promise<Map<number, Stats>> {
    // Read-only join to jobs for worker_id: the second documented cross-module read (the first is the available_workers view).
    const { rows } = await this.d.db.query<RatingParts & { worker_id: number; tags: string[] }>(
      `SELECT j.worker_id, r.quality, r.punctuality, r.price, r.tags FROM reviews r JOIN jobs j ON j.id = r.job_id WHERE j.worker_id = ANY($1)`,
      [workerIds],
    );
    const accs = new Map<number, { sum: RatingParts; n: number; tags: Map<string, number> }>();
    for (const r of rows) {
      if (r.tags.includes(tagAbusive)) continue;
      let a = accs.get(r.worker_id);
      if (!a) accs.set(r.worker_id, (a = { sum: { quality: 0, punctuality: 0, price: 0 }, n: 0, tags: new Map() }));
      for (const k of ratingParts) a.sum[k] += r[k];
      a.n++;
      for (const t of r.tags) a.tags.set(t, (a.tags.get(t) ?? 0) + 1);
    }
    const out = new Map<number, Stats>();
    for (const [wid, a] of accs) {
      const names = [...a.tags.keys()].sort((x, y) => a.tags.get(y)! - a.tags.get(x)! || (x < y ? -1 : x > y ? 1 : 0));
      const mean = { quality: a.sum.quality / a.n, punctuality: a.sum.punctuality / a.n, price: a.sum.price / a.n };
      const parts = { quality: round1(mean.quality), punctuality: round1(mean.punctuality), price: round1(mean.price) };
      out.set(wid, { ratingAvg: overall(mean), ratingParts: parts, jobsDone: 0, tags: names.slice(0, maxStatsTags) });
    }
    return out;
  }

  // forWorker returns the worker's 20 newest reviews, excluding abusive ones.
  async forWorker(workerId: number): Promise<Review[]> {
    // Read-only join to jobs for worker_id (see computeStats).
    const { rows } = await this.d.db.query<ReviewRow>(
      `SELECT ${reviewCols}
       FROM reviews r JOIN jobs j ON j.id = r.job_id
       WHERE j.worker_id = $1 AND NOT ('abusive_or_spam' = ANY(r.tags))
       ORDER BY r.created_at DESC, r.job_id DESC LIMIT 20`,
      [workerId],
    );
    return rows.map(toReview);
  }

  // byJob returns the review of a job, or 404 not_found. For the queue.
  async byJob(jobId: number): Promise<Review> {
    const { rows } = await this.d.db.query<ReviewRow>(`SELECT ${reviewCols} FROM reviews r WHERE job_id = $1`, [jobId]);
    if (!rows[0]) throw errNotFound;
    return toReview(rows[0]);
  }

  // reviewed reports which of the jobs have a review.
  async reviewed(jobIds: number[]): Promise<Set<number>> {
    if (jobIds.length === 0) return new Set();
    const { rows } = await this.d.db.query<{ job_id: number }>(`SELECT job_id FROM reviews WHERE job_id = ANY($1)`, [jobIds]);
    return new Set(rows.map((r) => r.job_id));
  }

  // setTags stores the AI-assigned tags (called by the queue). Unknown tags are dropped, duplicates removed.
  async setTags(jobId: number, tags: string[]): Promise<void> {
    const clean = [...new Set(tags.filter((t) => allowedTags.includes(t)))];
    const { rowCount } = await this.d.db.query(`UPDATE reviews SET tags = $2 WHERE job_id = $1`, [jobId, clean]);
    if (rowCount === 0) throw errNotFound;
    await this.invalidate((await this.d.jobs.forReview(jobId)).workerId);
  }

  // invalidate drops the worker's cached stats; Redis problems are ignored.
  private async invalidate(workerId: number): Promise<void> {
    await this.d.redis?.del(statsKey(workerId)).catch(() => {});
  }
}
