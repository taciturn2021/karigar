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
  // Phase 2: attach to the inline AI endpoints (onboarding answer, problem classification).
  ai: { name: "ai", limit: { n: 20, perMs: minute }, key: userKey },
} satisfies Record<string, Limiter>;

const g = globalThis as unknown as { __rrIdentity?: IdentityService };

export function identity(): IdentityService {
  g.__rrIdentity ??= new IdentityService(db(), verifierFromConfig(config()));
  return g.__rrIdentity;
}

export const media = () => new Media(config().mediaDir);

// workerCard fills the `worker` field of /api/me and the session response.
// Phase 2 seam: replace with the workers module's card(userId), which returns null for users
// without a worker profile. Until then every user has worker: null.
export const workerCard: WorkerCardFunc = async () => null;

export const withApi = createApi({
  redis,
  authenticate: (token) => identity().authenticate(token),
  perIP: limits.perIP,
  userLimits: [limits.writes],
});
