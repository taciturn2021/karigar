// Wiring, the equivalent of the Go cmd/app/main.go: one place that builds the module services and
// the rate limits. Everything is created on first use, once per process.
import { IdentityService } from "./identity/service";
import { verifierFromConfig } from "./identity/verifier";
import type { WorkerCardFunc } from "./identity/http";
import { createApi } from "./platform/api";
import { config } from "./platform/config";
import { db } from "./platform/db";
import { Media } from "./platform/media";
import { clientIP, userKey, writesOnly, type Limiter } from "./platform/ratelimit";
import { redis } from "./platform/redis";
import { ProblemsService, type ClassifyFunc } from "./problems/service";
import { WorkersService, type ExtractFunc, type PriceRange, type Review, type Stats } from "./workers/service";

const minute = 60_000;

// Rate limits (Redis token buckets shared by all app instances; Redis down = allowed). Plain API
// calls get generous limits that only stop floods and scripts; the tight limits are on the routes
// that spend AI gateway money. Bucket names match the Go backend, so both share buckets in Redis.
export const limits = {
  // Per IP on everything. A whole venue can share one IP.
  perIP: { name: "ip", limit: { n: 1200, perMs: minute }, key: clientIP },
  // Signing in verifies a token and may create a user: per IP, on POST /api/auth/session only.
  session: { name: "session", limit: { n: 120, perMs: minute }, key: clientIP },
  // Per user on every write behind auth (applied automatically by withApi({ auth: true })).
  writes: { name: "writes", limit: { n: 300, perMs: minute }, key: writesOnly(userKey) },
  // Phase 2: attach to POST /api/jobs/[id]/messages (a chat message queues STT/LLM/TTS work).
  chat: { name: "chat", limit: { n: 30, perMs: minute }, key: userKey },
  // Phase 2: attach to POST /api/jobs (a new job queues LLM + TTS for the brief).
  newJobs: { name: "jobs", limit: { n: 50, perMs: 10 * minute }, key: userKey },
  // On the inline AI endpoints: POST /api/workers/onboard and POST /api/problems.
  ai: { name: "ai", limit: { n: 20, perMs: minute }, key: userKey },
} satisfies Record<string, Limiter>;

const g = globalThis as unknown as { __rrIdentity?: IdentityService; __workers?: WorkersService; __problems?: ProblemsService };

export function identity(): IdentityService {
  g.__rrIdentity ??= new IdentityService(db(), verifierFromConfig(config()));
  return g.__rrIdentity;
}

export const media = () => new Media(config().mediaDir);

// Temporary seams for modules that are not ported yet. Each behaves like the Go backend when the
// dependency is absent or has no data.
// Phase 2b seam: review aggregates (reviews.Stats) plus jobs done (jobs.JobsDone) per worker.
export const workerStats = async (_ids: number[]): Promise<Map<number, Stats>> => new Map();
// Phase 2b seam: a worker's reviews (reviews.ForWorker).
export const workerReviews = async (_workerId: number): Promise<Review[]> => [];
// Phase 2b seam: the price range for a trade (jobs.PriceRange).
export const tradePriceRange = async (_trade: string): Promise<PriceRange | null> => null;
// Phase 3 seam: the onboarding AI (ai.Extract). null means no AI: answers come back empty.
export const onboardExtract: ExtractFunc | null = null;
// Phase 3 seam: problem classification (ai.Classify). null means no AI: the trade is null and the
// description is the customer's text.
export const problemClassify: ClassifyFunc | null = null;

export function workers(): WorkersService {
  g.__workers ??= new WorkersService({
    db: db(),
    media: media(),
    users: identity(),
    stats: workerStats,
    reviews: workerReviews,
    priceRange: tradePriceRange,
    extract: onboardExtract,
  });
  return g.__workers;
}

export function problems(): ProblemsService {
  g.__problems ??= new ProblemsService({ media: media(), classify: problemClassify, priceRange: tradePriceRange });
  return g.__problems;
}

// workerCard fills the `worker` field of /api/me and the session response: the caller's card, or
// null for users without a worker profile.
export const workerCard: WorkerCardFunc = (userId) => workers().card(userId);

export const withApi = createApi({
  redis,
  authenticate: (token) => identity().authenticate(token),
  perIP: limits.perIP,
  userLimits: [limits.writes],
});
