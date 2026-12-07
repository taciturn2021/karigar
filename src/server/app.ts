// Wiring: one place that builds the module services and
// the rate limits. Everything is created on first use, once per process.
import { gatewayFromEnv, type Gateway } from "./ai/gateway";
import { classify, extract } from "./ai/inline";
import { hasPrice, jobBrief, price, reviewTags, speak, transcribe, trustSummary, urduMessage } from "./ai/urdu";
import { IdentityService } from "./identity/service";
import { verifierFromConfig } from "./identity/verifier";
import type { WorkerCardFunc } from "./identity/http";
import { createApi } from "./platform/api";
import { config } from "./platform/config";
import { db } from "./platform/db";
import { Media } from "./platform/media";
import { clientIP, userKey, writesOnly, type Limiter } from "./platform/ratelimit";
import { TaskQueue } from "./platform/queue";
import { newRedis, redis } from "./platform/redis";
import type { TaskDeps } from "./tasks/tasks";
import { JobsService } from "./jobs/service";
import { ProblemsService, type ClassifyFunc } from "./problems/service";
import { ReviewsService } from "./reviews/service";
import { SafetyService } from "./safety/service";
import { cnicKeys } from "./verification/cnic";
import { VerificationService } from "./verification/service";
import { WorkersService, type ExtractFunc, type PriceRange, type Review, type Stats } from "./workers/service";

const minute = 60_000;

// Rate limits (Redis token buckets shared by all app instances; Redis down = allowed). Plain API
// calls get generous limits that only stop floods and scripts; the tight limits are on the routes
// that spend AI gateway money. Bucket names are part of the Redis key layout.
export const limits = {
  // Per IP on everything. A whole venue can share one IP.
  perIP: { name: "ip", limit: { n: 1200, perMs: minute }, key: clientIP },
  // Signing in verifies a token and may create a user: per IP, on POST /api/auth/session only.
  session: { name: "session", limit: { n: 120, perMs: minute }, key: clientIP },
  // Per user on every write behind auth (applied automatically by withApi({ auth: true })).
  writes: { name: "writes", limit: { n: 300, perMs: minute }, key: writesOnly(userKey) },
  // On POST /api/jobs/[id]/messages (a chat message queues STT/LLM/TTS work).
  chat: { name: "chat", limit: { n: 30, perMs: minute }, key: userKey },
  // On POST /api/jobs (a new job queues LLM + TTS for the brief).
  newJobs: { name: "jobs", limit: { n: 50, perMs: 10 * minute }, key: userKey },
  // On the inline AI endpoints: POST /api/workers/onboard and POST /api/problems.
  ai: { name: "ai", limit: { n: 20, perMs: minute }, key: userKey },
  // On POST /api/workers/me/verification (a CNIC and card photo): a few tries an hour per user.
  idCheck: { name: "idcheck", limit: { n: 5, perMs: 60 * minute }, key: userKey },
  // On POST /api/jobs/[id]/sos. Generous: someone in danger may tap again and again, and the app
  // retries a failed report; this only stops a script.
  sos: { name: "sos", limit: { n: 60, perMs: 10 * minute }, key: userKey },
} satisfies Record<string, Limiter>;

const g = globalThis as unknown as {
  __karigarIdentity?: IdentityService;
  __workers?: WorkersService;
  __problems?: ProblemsService;
  __jobs?: JobsService;
  __reviews?: ReviewsService;
  __taskQueue?: TaskQueue;
  __gateway?: Gateway | null;
  __verification?: VerificationService;
  __safety?: SafetyService;
};

export function identity(): IdentityService {
  g.__karigarIdentity ??= new IdentityService(db(), verifierFromConfig(config()), config);
  return g.__karigarIdentity;
}

export const media = () => new Media(config().mediaDir);

// Review aggregates (reviews.stats) merged with jobs done (jobs.jobsDone) per worker. A worker with
// completed jobs but no reviews gets jobsDone with no rating and no tags.
export const workerStats = async (ids: number[]): Promise<Map<number, Stats>> => {
  const st = await reviews().stats(ids);
  for (const [id, n] of await jobs().jobsDone(ids)) {
    st.set(id, { ...(st.get(id) ?? { ratingAvg: null, ratingParts: null, tags: [] }), jobsDone: n });
  }
  return st;
};
export const workerReviews = (workerId: number): Promise<Review[]> => reviews().forWorker(workerId);
export const tradePriceRange = (trade: string): Promise<PriceRange | null> => jobs().priceRange(trade);

// The background task queue, on its own Redis connection. app.test.ts spies on these functions.
export function taskQueue(): TaskQueue {
  if (!g.__taskQueue) {
    const c = config();
    g.__taskQueue = new TaskQueue(newRedis(c.redisAddr, c.redisPassword));
  }
  return g.__taskQueue;
}
export const queue = {
  jobBrief: (jobId: number) => taskQueue().jobBrief(jobId),
  transcribe: (messageId: number) => taskQueue().transcribe(messageId),
  speech: (messageId: number) => taskQueue().speech(messageId),
  reviewAnalyze: (jobId: number) => taskQueue().reviewAnalyze(jobId),
};

// enqueue failures are logged, never shown to the user: the write they follow has already succeeded.
const enqueue = (what: string, fn: (id: number) => Promise<void>) => async (id: number) => {
  try {
    await fn(id);
  } catch (err) {
    console.error(`enqueue ${what} ${id}:`, err);
  }
};

// gateway is the AI client, or null without AI_GATEWAY_API_KEY: inline AI is off and the UI shows
// pickers, and the queue consumer does not start.
export function gateway(): Gateway | null {
  if (g.__gateway === undefined) g.__gateway = process.env.AI_GATEWAY_API_KEY ? gatewayFromEnv(redis()) : null;
  return g.__gateway;
}

// The onboarding AI. null means no AI: answers come back empty.
export function onboardExtract(): ExtractFunc | null {
  const ai = gateway();
  return ai && ((audioPath, field) => extract(ai, audioPath, field));
}
// Problem classification. null means no AI: the trade is null and the description is the customer's text.
export function problemClassify(): ClassifyFunc | null {
  const ai = gateway();
  return ai && ((inp) => classify(ai, inp));
}

export function workers(): WorkersService {
  g.__workers ??= new WorkersService({
    db: db(),
    media: media(),
    users: identity(),
    stats: workerStats,
    reviews: workerReviews,
    priceRange: tradePriceRange,
    extract: onboardExtract(),
    verified: (ids) => verification().verified(ids),
    hidden: () => identity().adminIds(),
  });
  return g.__workers;
}

// Identity checks (CNIC). Off, with 503 on submit, while CNIC_KEY is missing or malformed.
export function verification(): VerificationService {
  const c = config();
  g.__verification ??= new VerificationService({
    db: db(),
    privateDir: c.privateDir,
    mediaDir: c.mediaDir,
    keys: () => cnicKeys(config()),
    cards: (ids) => workers().cards(ids),
  });
  return g.__verification;
}

// SOS alerts. Reads jobs and users through their modules.
export function safety(): SafetyService {
  g.__safety ??= new SafetyService({
    db: db(),
    jobs: (ids) => jobs().rows(ids),
    users: (ids) => identity().users(ids),
    contacts: (ids) => identity().emergencyContacts(ids),
  });
  return g.__safety;
}

export function jobs(): JobsService {
  g.__jobs ??= new JobsService({
    db: db(),
    media: media(),
    redis: redis(),
    users: identity(),
    workers: workers(),
    reviewed: (ids) => reviews().reviewed(ids),
    onJobCreated: enqueue("job brief", (id) => queue.jobBrief(id)),
    onVoiceMessage: enqueue("transcribe", (id) => queue.transcribe(id)),
    onTextMessage: enqueue("speech", (id) => queue.speech(id)),
  });
  return g.__jobs;
}

export function reviews(): ReviewsService {
  g.__reviews ??= new ReviewsService({
    db: db(),
    media: media(),
    redis: redis(),
    jobs: jobs(),
    onReviewCreated: enqueue("review analyze", (id) => queue.reviewAnalyze(id)),
  });
  return g.__reviews;
}

export function problems(): ProblemsService {
  g.__problems ??= new ProblemsService({ media: media(), classify: problemClassify(), priceRange: tradePriceRange });
  return g.__problems;
}

// workerCard fills the `worker` field of /api/me and the session response: the caller's card, or
// null for users without a worker profile.
export const workerCard: WorkerCardFunc = (userId) => workers().card(userId);

// taskDeps are what the queue consumer's handlers use; null without AI.
export function taskDeps(): TaskDeps | null {
  const ai = gateway();
  if (!ai) return null;
  return {
    jobs: jobs(),
    reviews: reviews(),
    workers: workers(),
    media: media(),
    ai: {
      transcribe: (p) => transcribe(ai, p),
      hasPrice: (t) => hasPrice(ai, t),
      price: (t) => price(ai, t),
      urduMessage: (t) => urduMessage(ai, t),
      jobBrief: (inp) => jobBrief(ai, inp),
      speak: (t) => speak(ai, t),
      reviewTags: (t) => reviewTags(ai, t),
      trustSummary: (lines) => trustSummary(ai, lines),
    },
  };
}

export const withApi = createApi({
  redis,
  authenticate: (token) => identity().authenticate(token),
  perIP: limits.perIP,
  userLimits: [limits.writes],
});
