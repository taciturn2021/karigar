// The whole demo across both roles through the real route files, the withApi wrapper (rate limits
// and dev-token auth), the app wiring, Postgres and Redis.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as authSession from "@/app/api/auth/session/route";
import * as jobDetail from "@/app/api/jobs/[id]/route";
import * as jobMessages from "@/app/api/jobs/[id]/messages/route";
import * as offerAccept from "@/app/api/jobs/[id]/offers/[message_id]/accept/route";
import * as offerReject from "@/app/api/jobs/[id]/offers/[message_id]/reject/route";
import * as jobReview from "@/app/api/jobs/[id]/review/route";
import * as jobStatus from "@/app/api/jobs/[id]/status/route";
import * as jobsRoot from "@/app/api/jobs/route";
import * as me from "@/app/api/me/route";
import * as problemsRoute from "@/app/api/problems/route";
import * as workerDetail from "@/app/api/workers/[id]/route";
import * as workersMe from "@/app/api/workers/me/route";
import * as workersOnline from "@/app/api/workers/me/online/route";
import * as workersRoot from "@/app/api/workers/route";
import { queue, taskQueue } from "./app";
import { db } from "./platform/db";
import { redis } from "./platform/redis";
import { matchRoute, newSchema } from "./testutil";

type Mod = Record<string, unknown>;
// The route files by URL pattern; /api/workers/me is listed before /api/workers/:id, as the
// file-system router prefers the static segment.
const routes: [string, Mod][] = [
  ["/api/auth/session", authSession],
  ["/api/me", me],
  ["/api/problems", problemsRoute],
  ["/api/workers", workersRoot],
  ["/api/workers/me", workersMe],
  ["/api/workers/me/online", workersOnline],
  ["/api/workers/:id", workerDetail],
  ["/api/jobs", jobsRoot],
  ["/api/jobs/:id", jobDetail],
  ["/api/jobs/:id/messages", jobMessages],
  ["/api/jobs/:id/offers/:message_id/accept", offerAccept],
  ["/api/jobs/:id/offers/:message_id/reject", offerReject],
  ["/api/jobs/:id/status", jobStatus],
  ["/api/jobs/:id/review", jobReview],
];

type Handler = (req: Request, rc: { params: Promise<Record<string, string>> }) => Promise<Response>;

// call sends body as JSON, or as multipart when it is FormData, and parses the JSON answer.
async function call(method: string, target: string, token: string, body?: unknown): Promise<{ status: number; body: any }> {
  const url = new URL("http://x" + target);
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = "Bearer " + token;
  let b: BodyInit | undefined;
  if (body instanceof FormData) b = body;
  else if (body !== undefined) {
    b = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = String(Buffer.byteLength(b));
  }
  for (const [pattern, mod] of routes) {
    const params = matchRoute(pattern, url.pathname);
    if (!params) continue;
    const h = mod[method] as Handler | undefined;
    if (!h) throw new Error(`${method} ${url.pathname}: method not exported`);
    const res = await h(new Request(url, { method, headers, body: b }), { params: Promise.resolve(params) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  throw new Error(`no route for ${url.pathname}`);
}

function must(res: { status: number; body: any }, want: number, what: string): any {
  expect(res.status, `${what}: ${JSON.stringify(res.body)}`).toBe(want);
  return res.body;
}

function form(fields: Record<string, string>, file?: [string, string, string]) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (file) fd.append(file[0], new Blob([file[2]]), file[1]);
  return fd;
}

let drop: () => Promise<void>;

beforeAll(async () => {
  const s = await newSchema();
  drop = s.drop;
  // The app reads its settings from the environment when the pool and clients are first created.
  process.env.DATABASE_URL = s.url;
  process.env.REDIS_ADDR = process.env.TEST_REDIS_ADDR;
  process.env.MEDIA_DIR = mkdtempSync(path.join(tmpdir(), "app-"));
  process.env.AUTH_DEV = "1";
  delete process.env.FIREBASE_PROJECT_ID;
  // The app's client uses Redis DB 0, which no other test file touches; start it empty.
  await redis().flushdb();
});

afterAll(async () => {
  await taskQueue().close();
  await db().end();
  await redis().quit();
  await drop();
});

describe("app", () => {
  it("full flow", async () => {
    const queued = {
      jobBrief: vi.spyOn(queue, "jobBrief"),
      transcribe: vi.spyOn(queue, "transcribe"),
      speech: vi.spyOn(queue, "speech"),
      reviewAnalyze: vi.spyOn(queue, "reviewAnalyze"),
    };
    const wTok = "dev:e2e-worker";
    const cTok = "dev:e2e-customer";
    const c2Tok = "dev:e2e-customer2";

    // --- Worker signs in, builds a profile, goes online.
    let obj = must(await call("POST", "/api/auth/session", wTok, { role: "worker" }), 200, "worker session");
    const workerId: number = obj.user.id;
    expect(obj.worker).toBeNull();
    must(
      await call("PUT", "/api/workers/me", wTok, { name: "Akram", trade: "plumber", skills: ["leaks", "geyser"], years_exp: 12, area: "G-10", lat: 33.6844, lng: 73.0145, team_size: 3 }),
      200,
      "save profile",
    );
    must(await call("PUT", "/api/workers/me/online", wTok, { is_online: true }), 200, "go online");

    // --- Customer signs in and finds the worker nearby.
    must(await call("POST", "/api/auth/session", cTok, { role: "customer" }), 200, "customer session");
    let list = must(await call("GET", "/api/workers?trade=plumber&lat=33.6938&lng=73.0652", cTok), 200, "search");
    expect(list.map((c: { id: number }) => c.id)).toEqual([workerId]);
    expect(list[0].distance_km).toBeGreaterThan(4); // G-10 to F-8 is about 4.8 km
    expect(list[0].distance_km).toBeLessThan(6);
    // Akram works with two helpers, so he is also in the teams-only list.
    expect(list[0].team_size).toBe(3);
    list = must(await call("GET", "/api/workers?trade=plumber&lat=33.6938&lng=73.0652&team=1", cTok), 200, "search teams");
    expect(list.map((c: { id: number }) => c.id)).toEqual([workerId]);

    // A customer cannot use worker endpoints, and nobody gets in without a token.
    must(await call("PUT", "/api/workers/me/online", cTok, { is_online: true }), 403, "customer on worker route");
    must(await call("GET", "/api/jobs", ""), 401, "no token");

    // --- Customer describes the problem (no AI wired: falls back to the trade picker, never fails).
    obj = must(await call("POST", "/api/problems", cTok, form({ text: "nalka tapak raha hai" })), 200, "describe problem");
    expect(obj).toMatchObject({ trade: null, urgency: "now", description: "nalka tapak raha hai" });

    // --- Customer requests a 3-day job for the team; its brief is queued.
    const newJob = { worker_id: workerId, trade: "plumber", description: "Kitchen tap leaking", urgency: "now", lat: 33.6938, lng: 73.0652 };
    obj = must(await call("POST", "/api/jobs", cTok, { ...newJob, days: 3 }), 201, "create job");
    const jobId: number = obj.id;
    expect(obj).toHaveProperty("brief_ur", null);
    expect(obj).toMatchObject({ days: 3, agreed_price: null, total_price: null, worker: { team_size: 3 } });
    expect(queued.jobBrief).toHaveBeenCalledWith(jobId);

    // --- A second customer also requests the worker while they are still free.
    must(await call("POST", "/api/auth/session", c2Tok, { role: "customer" }), 200, "customer 2 session");
    obj = must(await call("POST", "/api/jobs", c2Tok, { ...newJob, description: "Geyser not heating" }), 201, "create job 2");
    expect(obj.days).toBe(1); // no days given: one day
    const job2: number = obj.id;

    // --- Customer types a message; Urdu text + speech for the worker is queued.
    obj = must(await call("POST", `/api/jobs/${jobId}/messages`, cTok, { kind: "text", body: "Kab tak pohanch jayen ge?" }), 201, "customer text");
    expect(obj).toHaveProperty("speech_url", null);
    expect(obj.body_ur).toBeNull();
    expect(queued.speech).toHaveBeenCalledWith(obj.id);

    // --- Worker replies with a voice note; its transcript is queued.
    obj = must(await call("POST", `/api/jobs/${jobId}/messages`, wTok, form({}, ["audio", "note.webm", "fake opus bytes"])), 201, "voice note");
    expect(obj).toMatchObject({ kind: "voice", body: null });
    expect(obj.audio_url).toMatch(/^\/media\/audio\//);
    expect(queued.transcribe).toHaveBeenCalledWith(obj.id);

    // --- Worker makes offers on both jobs (a daily rate on the 3-day job); the first customer accepts: booked.
    const offerId: number = must(await call("POST", `/api/jobs/${jobId}/messages`, wTok, { kind: "offer", offer_price: 1500 }), 201, "offer").id;
    const offer2: number = must(await call("POST", `/api/jobs/${job2}/messages`, wTok, { kind: "offer", offer_price: 1800 }), 201, "offer 2").id;
    obj = must(await call("POST", `/api/jobs/${jobId}/offers/${offerId}/accept`, cTok), 200, "accept");
    expect(obj).toMatchObject({ status: "confirmed", days: 3, agreed_price: 1500, total_price: 4500 });
    // The customer has the start code; the worker never sees it.
    const startCode: string = must(await call("GET", `/api/jobs/${jobId}`, cTok), 200, "customer job").job.start_code;
    expect(startCode).toMatch(/^\d{4}$/);
    const asWorker = must(await call("GET", `/api/jobs/${jobId}`, wTok), 200, "worker job");
    expect(asWorker.job.start_code).toBeNull();
    expect(JSON.stringify(must(await call("GET", "/api/jobs", wTok), 200, "worker jobs"))).not.toContain(`"${startCode}"`);
    // No plumber job is completed yet, so there is no usual price to compare offers with.
    expect(asWorker.price_range).toBeNull();

    // --- The second customer's accept now fails: the worker is on another job.
    obj = must(await call("POST", `/api/jobs/${job2}/offers/${offer2}/accept`, c2Tok), 409, "accept 2");
    expect(obj).toEqual({ error: "worker_busy", message: "this worker is already on another job" });
    expect(must(await call("GET", `/api/jobs/${job2}`, c2Tok), 200, "job 2").job.status).toBe("requested");

    // --- The worker is engaged: another customer no longer finds them.
    list = must(await call("GET", "/api/workers?trade=plumber&lat=33.6938&lng=73.0652", c2Tok), 200, "search while busy");
    expect(list).toEqual([]);

    // --- Worker arrives: the customer's code is needed to start (a wrong one is refused), then the job is done; customer reviews it.
    const wrong = startCode === "0000" ? "1111" : "0000";
    must(await call("POST", `/api/jobs/${jobId}/status`, cTok, { status: "in_progress", code: startCode }), 403, "customer starts");
    expect(must(await call("POST", `/api/jobs/${jobId}/status`, wTok, { status: "in_progress", code: wrong }), 400, "wrong code").error).toBe("wrong_code");
    must(await call("POST", `/api/jobs/${jobId}/status`, wTok, { status: "in_progress", code: startCode }), 200, "start with the code");
    obj = must(await call("POST", `/api/jobs/${jobId}/status`, wTok, { status: "completed" }), 200, "complete");
    expect(obj).toMatchObject({ status: "completed", days: 3, agreed_price: 1500, total_price: 4500 });
    must(await call("POST", `/api/jobs/${jobId}/review`, cTok, form({ quality: "5" })), 400, "review without all three ratings");
    obj = must(await call("POST", `/api/jobs/${jobId}/review`, cTok, form({ quality: "5", punctuality: "5", price: "4", body: "Came in 20 minutes, fixed it properly" })), 201, "review");
    expect(obj).toMatchObject({ rating: 4.7, quality: 5, punctuality: 5, price: 4 });
    expect(queued.reviewAnalyze).toHaveBeenCalledWith(jobId);
    must(await call("POST", `/api/jobs/${jobId}/review`, cTok, form({ quality: "4", punctuality: "4", price: "4" })), 409, "second review");

    // --- The next customer sees the trust information.
    obj = must(await call("GET", `/api/workers/${workerId}`, c2Tok), 200, "worker detail");
    expect(obj).toMatchObject({ rating_avg: 4.7, rating_parts: { quality: 5, punctuality: 5, price: 4 }, jobs_done: 1, team_size: 3 });
    expect(obj.reviews).toHaveLength(1);
    obj = must(await call("GET", `/api/jobs/${jobId}`, cTok), 200, "job detail");
    expect(obj.job.reviewed).toBe(true);
    expect(obj.messages).toHaveLength(3);
    obj = must(await call("GET", "/api/me", wTok), 200, "worker /me");
    expect(obj.worker.available).toBe(true); // free again after completion

    // --- Someone who is not on the job cannot see it.
    must(await call("GET", `/api/jobs/${jobId}`, c2Tok), 404, "outsider");
    expect(must(await call("GET", "/api/jobs", c2Tok), 200, "customer 2 jobs").map((j: { id: number }) => j.id)).toEqual([job2]);
    // Rejecting works for the open job.
    expect(must(await call("POST", `/api/jobs/${job2}/offers/${offer2}/reject`, c2Tok), 200, "reject").offer_status).toBe("rejected");
  });

  // The AI-backed chat route has a tight per-user limit; plain writes by the same user do not share it.
  it("route rate limits", async () => {
    const tok = "dev:rl-cust";
    must(await call("POST", "/api/auth/session", tok, { role: "customer" }), 200, "session");
    // Job 999 does not exist and the body has no kind, so every message fails until the chat bucket (30) runs out.
    for (let i = 0; i < 30; i++) {
      expect((await call("POST", "/api/jobs/999/messages", tok, { body: "hi" })).status, `message ${i + 1}`).not.toBe(429);
    }
    must(await call("POST", "/api/jobs/999/messages", tok, { body: "hi" }), 429, "31st message");
    expect((await call("POST", "/api/jobs/999/status", tok, { status: "cancelled" })).status).not.toBe(429);
    must(await call("GET", "/api/jobs", tok), 200, "list jobs");
    // New jobs have their own bucket (50 per 10 minutes).
    for (let i = 0; i < 50; i++) expect((await call("POST", "/api/jobs", tok, {})).status, `job ${i + 1}`).toBe(400);
    must(await call("POST", "/api/jobs", tok, {}), 429, "51st job");
  });
});
