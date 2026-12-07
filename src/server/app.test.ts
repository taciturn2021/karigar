// The whole demo across both roles through the real route files, the withApi wrapper (rate limits
// and dev-token auth), the app wiring, Postgres and Redis.
import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as adminChecks from "@/app/api/admin/identity-checks/route";
import * as adminCheck from "@/app/api/admin/identity-checks/[id]/route";
import * as adminDecision from "@/app/api/admin/identity-checks/[id]/decision/route";
import * as adminPhoto from "@/app/api/admin/identity-checks/[id]/photo/route";
import * as adminSos from "@/app/api/admin/sos/route";
import * as adminSosHandle from "@/app/api/admin/sos/[id]/handle/route";
import * as authSession from "@/app/api/auth/session/route";
import * as jobDetail from "@/app/api/jobs/[id]/route";
import * as jobMessages from "@/app/api/jobs/[id]/messages/route";
import * as offerAccept from "@/app/api/jobs/[id]/offers/[message_id]/accept/route";
import * as offerReject from "@/app/api/jobs/[id]/offers/[message_id]/reject/route";
import * as jobReview from "@/app/api/jobs/[id]/review/route";
import * as jobStatus from "@/app/api/jobs/[id]/status/route";
import * as jobSos from "@/app/api/jobs/[id]/sos/route";
import * as jobsRoot from "@/app/api/jobs/route";
import * as me from "@/app/api/me/route";
import * as meContact from "@/app/api/me/emergency-contact/route";
import * as priceRange from "@/app/api/price-range/route";
import * as problemsRoute from "@/app/api/problems/route";
import * as workerDetail from "@/app/api/workers/[id]/route";
import * as workersMe from "@/app/api/workers/me/route";
import * as workersOnline from "@/app/api/workers/me/online/route";
import * as workersVerification from "@/app/api/workers/me/verification/route";
import * as mediaRoute from "@/app/media/[...path]/route";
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
  ["/api/me/emergency-contact", meContact],
  ["/api/price-range", priceRange],
  ["/api/problems", problemsRoute],
  ["/api/workers", workersRoot],
  ["/api/workers/me", workersMe],
  ["/api/workers/me/online", workersOnline],
  ["/api/workers/me/verification", workersVerification],
  ["/api/workers/:id", workerDetail],
  ["/api/jobs", jobsRoot],
  ["/api/jobs/:id", jobDetail],
  ["/api/jobs/:id/messages", jobMessages],
  ["/api/jobs/:id/offers/:message_id/accept", offerAccept],
  ["/api/jobs/:id/offers/:message_id/reject", offerReject],
  ["/api/jobs/:id/status", jobStatus],
  ["/api/jobs/:id/review", jobReview],
  ["/api/jobs/:id/sos", jobSos],
  ["/api/admin/identity-checks", adminChecks],
  ["/api/admin/identity-checks/:id", adminCheck],
  ["/api/admin/identity-checks/:id/photo", adminPhoto],
  ["/api/admin/identity-checks/:id/decision", adminDecision],
  ["/api/admin/sos", adminSos],
  ["/api/admin/sos/:id/handle", adminSosHandle],
];

type Handler = (req: Request, rc: { params: Promise<Record<string, string>> }) => Promise<Response>;

// call sends body as JSON, or as multipart when it is FormData, and parses the JSON answer.
async function call(method: string, target: string, token: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await send(method, target, token, body);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

// send is call without reading the answer.
async function send(method: string, target: string, token: string, body?: unknown): Promise<Response> {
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
    return h(new Request(url, { method, headers, body: b }), { params: Promise.resolve(params) });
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
  // The public media folder and the private one side by side, as in Docker (/media and /private).
  const dir = mkdtempSync(path.join(tmpdir(), "app-"));
  process.env.MEDIA_DIR = path.join(dir, "media");
  process.env.PRIVATE_DIR = path.join(dir, "private");
  mkdirSync(process.env.MEDIA_DIR);
  process.env.AUTH_DEV = "1";
  // No CNIC_KEY: dev mode uses the fixed development key.
  delete process.env.CNIC_KEY;
  process.env.ADMINS = "dev:t-admin";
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

  // The admin role and identity checks through the real routes. CNIC = the worker's number.
  it("admins and identity checks", async () => {
    const CNIC = "3740512345673";
    const admin = "dev:t-admin";
    const wTok = "dev:id-worker";
    const cTok = "dev:id-customer";
    const forbidden = { error: "forbidden", message: "not allowed" };

    // --- Nobody can ask to be an admin; a listed person is one whatever they pick.
    must(await call("POST", "/api/auth/session", "dev:t-hopeful", { role: "admin" }), 400, "admin role from the client");
    let obj = must(await call("POST", "/api/auth/session", admin, { role: "customer" }), 200, "admin session");
    expect(obj).toMatchObject({ user: { role: "admin" }, worker: null });
    const adminId: number = obj.user.id;
    expect(must(await call("GET", "/api/me", admin), 200, "admin /me").user.role).toBe("admin");

    must(await call("POST", "/api/auth/session", wTok, { role: "worker" }), 200, "worker session");
    const workerId: number = must(
      await call("PUT", "/api/workers/me", wTok, { name: "Saleem", trade: "electrician", area: "G-10", lat: 33.6844, lng: 73.0145 }),
      200,
      "profile",
    ).id;
    must(await call("PUT", "/api/workers/me/online", wTok, { is_online: true }), 200, "online");
    must(await call("POST", "/api/auth/session", cTok, { role: "customer" }), 200, "customer session");

    // --- Security 6: admin routes are for admins only (401 signed out, 403 for anyone else) ...
    const adminRoutes: [string, string, unknown?][] = [
      ["GET", "/api/admin/identity-checks"],
      ["GET", `/api/admin/identity-checks/${workerId}`],
      ["GET", `/api/admin/identity-checks/${workerId}/photo`],
      ["POST", `/api/admin/identity-checks/${workerId}/decision`, { decision: "verified" }],
    ];
    for (const [method, target, body] of adminRoutes) {
      expect(must(await call(method, target, "", body), 401, `${target} signed out`).error).toBe("unauthorized");
      for (const tok of [wTok, cTok]) expect(must(await call(method, target, tok, body), 403, `${target} as ${tok}`)).toEqual(forbidden);
    }
    // ... and admins cannot post problems, book, chat, or act as a worker.
    for (const [method, target, body] of [
      ["POST", "/api/problems", form({ text: "leak" })],
      ["POST", "/api/jobs", {}],
      ["GET", "/api/jobs"],
      ["POST", "/api/jobs/1/messages", { kind: "text", body: "hi" }],
      ["GET", "/api/workers?trade=electrician"],
      ["GET", `/api/workers/${workerId}`],
      ["PUT", "/api/workers/me/online", { is_online: true }],
      ["GET", "/api/workers/me/verification"],
      ["POST", "/api/workers/me/verification", form({ cnic: CNIC })],
    ] as [string, string, unknown?][]) {
      expect(must(await call(method, target, admin, body), 403, `admin ${method} ${target}`)).toEqual(forbidden);
    }
    // Only the worker submits for their own profile.
    must(await call("POST", "/api/workers/me/verification", cTok, form({ cnic: CNIC })), 403, "customer submits");

    // --- The worker submits; the card shows no badge yet.
    let card = must(await call("GET", `/api/workers/${workerId}`, cTok), 200, "detail before").verified;
    expect(card).toBe(false);
    expect(must(await call("GET", "/api/workers/me/verification", wTok), 200, "own before")).toMatchObject({ available: true, status: "none" });
    const photo = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
    const fd = new FormData();
    fd.append("cnic", "37405-1234567-3");
    fd.append("photo", new Blob([photo]), "IMG_0001.jpg");
    obj = must(await call("POST", "/api/workers/me/verification", wTok, fd), 200, "submit");
    expect(obj).toMatchObject({ status: "pending", cnic_masked: "*****-****567-3" });

    // --- The admin's list, the full number and the photo.
    expect(must(await call("GET", "/api/admin/identity-checks", admin), 200, "list")).toEqual([
      { worker_id: workerId, name: "Saleem", trade: "electrician", area: "G-10", submitted_at: obj.submitted_at },
    ]);
    expect(must(await call("GET", `/api/admin/identity-checks/${workerId}`, admin), 200, "view")).toMatchObject({ cnic: "37405-1234567-3", status: "pending", has_photo: true });
    // Security 4: the photo only through the admin route, with the stored type, never cached or sniffed ...
    const res = await send("GET", `/api/admin/identity-checks/${workerId}/photo`, admin);
    expect(res.status).toBe(200);
    expect(Object.fromEntries(["content-type", "cache-control", "x-content-type-options"].map((h) => [h, res.headers.get(h)]))).toEqual({
      "content-type": "image/jpeg",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(photo);
    // ... and never through /media, whatever the path trick.
    const [file] = readdirSync(path.join(process.env.PRIVATE_DIR!, "cnic"));
    const media = mediaRoute.GET as unknown as (req: Request, rc: { params: Promise<{ path: string[] }> }) => Promise<Response>;
    for (const p of [
      ["..", "private", "cnic", file],
      ["%2e%2e", "private", "cnic", file],
      ["..%2fprivate", "cnic", file],
      ["..%2Fprivate%2Fcnic%2F" + file],
      ["photo", "..", "..", "private", "cnic", file],
      ["%252e%252e", "private", "cnic", file],
      ["cnic", file],
    ]) {
      const r = await media(new Request("http://x/media/" + p.join("/")), { params: Promise.resolve({ path: p }) });
      expect(r.status, p.join("/")).toBe(404);
    }

    // --- Security 5: nothing the worker (or a customer) can fetch holds the number or the photo.
    const seen = [
      await call("GET", "/api/me", wTok),
      await call("GET", "/api/workers/me/verification", wTok),
      await call("GET", `/api/workers/${workerId}`, wTok),
      await call("GET", `/api/workers/${workerId}`, cTok),
      await call("GET", "/api/workers?trade=electrician&lat=33.6844&lng=73.0145", cTok),
    ].map((r) => JSON.stringify(r.body));
    for (const text of seen) {
      for (const leak of [CNIC, "37405-1234567", "3740512", file, "/photo", "identity-checks"]) expect(text).not.toContain(leak);
    }

    // --- The admin marks it verified (once): customers see the badge, and only the badge.
    must(await call("POST", `/api/admin/identity-checks/${workerId}/decision`, admin, { decision: "rejected" }), 400, "rejected without a reason");
    obj = must(await call("POST", `/api/admin/identity-checks/${workerId}/decision`, admin, { decision: "verified" }), 200, "decide");
    expect(obj).toMatchObject({ status: "verified", reason: null });
    must(await call("POST", `/api/admin/identity-checks/${workerId}/decision`, admin, { decision: "rejected", reason: "not_cnic" }), 409, "decide twice");
    expect(must(await call("GET", "/api/admin/identity-checks", admin), 200, "list after")).toEqual([]);
    card = must(await call("GET", `/api/workers/${workerId}`, cTok), 200, "detail after");
    expect(card.verified).toBe(true);
    const listed = must(await call("GET", "/api/workers?trade=electrician&lat=33.6844&lng=73.0145", cTok), 200, "search after");
    expect(listed.find((c: { id: number }) => c.id === workerId)).toMatchObject({ verified: true });
    expect(must(await call("GET", "/api/me", wTok), 200, "worker /me after").worker.verified).toBe(true);
    expect(must(await call("GET", "/api/workers/me/verification", wTok), 200, "own after")).toMatchObject({ status: "verified" });
    must(await call("POST", "/api/workers/me/verification", wTok, fd), 409, "resubmit when verified");
    expect(adminId).toBeGreaterThan(0);

    // --- An admin is never found as a worker; taken off ADMINS, they are a worker again at the next request.
    const formerWorker = "dev:t-admin2";
    must(await call("POST", "/api/auth/session", formerWorker, { role: "worker" }), 200, "second session");
    const formerId: number = must(
      await call("PUT", "/api/workers/me", formerWorker, { name: "Boss", trade: "electrician", area: "G-10", lat: 33.6844, lng: 73.0145 }),
      200,
      "second profile",
    ).id;
    must(await call("PUT", "/api/workers/me/online", formerWorker, { is_online: true }), 200, "second online");
    const ids = async () => must(await call("GET", "/api/workers?trade=electrician&lat=33.6844&lng=73.0145", cTok), 200, "search").map((c: { id: number }) => c.id);
    expect(await ids()).toContain(formerId);
    process.env.ADMINS = "dev:t-admin, dev:t-admin2";
    expect(await ids()).not.toContain(formerId);
    expect(must(await call("GET", "/api/me", formerWorker), 200, "listed /me")).toMatchObject({ user: { role: "admin" }, worker: null });
    process.env.ADMINS = "dev:t-admin";
    expect(await ids()).toContain(formerId);
    expect(must(await call("GET", "/api/me", formerWorker), 200, "unlisted /me").user.role).toBe("worker");
    must(await call("GET", "/api/admin/identity-checks", formerWorker), 403, "unlisted admin route");

    // --- Submissions are rate-limited per user: 5 an hour, whatever their outcome.
    const rl = "dev:id-rl";
    must(await call("POST", "/api/auth/session", rl, { role: "worker" }), 200, "rl session");
    for (let i = 0; i < 5; i++) expect((await call("POST", "/api/workers/me/verification", rl, form({ cnic: "1" }))).status, `try ${i + 1}`).not.toBe(429);
    must(await call("POST", "/api/workers/me/verification", rl, form({ cnic: "1" })), 429, "6th try");
    must(await call("GET", "/api/workers/me/verification", rl), 200, "reading is not limited");
  });

  // The emergency contact, SOS during a job and the admins' safety alerts, through the real routes.
  it("emergency contact, SOS and safety alerts", async () => {
    const admin = "dev:t-admin";
    const wTok = "dev:sos-worker";
    const cTok = "dev:sos-customer";
    const otherTok = "dev:sos-stranger";
    must(await call("POST", "/api/auth/session", admin, { role: "customer" }), 200, "admin session");
    must(await call("POST", "/api/auth/session", wTok, { role: "worker" }), 200, "worker session");
    const workerId: number = must(
      await call("PUT", "/api/workers/me", wTok, { name: "Rafiq", trade: "carpenter", area: "G-11", lat: 33.6701, lng: 72.9978 }),
      200,
      "profile",
    ).id;
    must(await call("PUT", "/api/workers/me/online", wTok, { is_online: true }), 200, "online");
    const customerId: number = must(await call("POST", "/api/auth/session", cTok, { role: "customer" }), 200, "customer session").user.id;
    must(await call("POST", "/api/auth/session", otherTok, { role: "customer" }), 200, "stranger session");

    // --- The emergency contact: own only, validated, stored in +92 form.
    expect(must(await call("GET", "/api/me/emergency-contact", cTok), 200, "no contact yet")).toBeNull();
    expect(must(await call("PUT", "/api/me/emergency-contact", cTok, { name: "Ammi", phone: "12345" }), 400, "bad phone").error).toBe("invalid_phone");
    must(await call("PUT", "/api/me/emergency-contact", cTok, { phone: "03001234567" }), 400, "no name");
    expect(must(await call("PUT", "/api/me/emergency-contact", cTok, { name: "Ammi", phone: "0300 765-4321" }), 200, "save")).toEqual({ name: "Ammi", phone: "+923007654321" });
    expect(must(await call("GET", "/api/me/emergency-contact", cTok), 200, "read back")).toEqual({ name: "Ammi", phone: "+923007654321" });
    must(await call("PUT", "/api/me/emergency-contact", wTok, { name: "Bhai Jan", phone: "+92 51 2345678" }), 200, "worker saves");
    must(await call("GET", "/api/me/emergency-contact", ""), 401, "signed out");

    // --- A booked job: request, offer, accept.
    const job = must(await call("POST", "/api/jobs", cTok, { worker_id: workerId, trade: "carpenter", description: "door hinge", urgency: "now", lat: 33.6702, lng: 72.998 }), 201, "job");
    expect(job.location).toBeNull(); // the address only once booked
    // SOS while only requested: 409, nothing stored.
    expect(must(await call("POST", `/api/jobs/${job.id}/sos`, cTok, {}), 409, "sos on a request").error).toBe("job_not_active");
    const offer = must(await call("POST", `/api/jobs/${job.id}/messages`, wTok, { kind: "offer", offer_price: 2500 }), 201, "offer");
    must(await call("POST", `/api/jobs/${job.id}/offers/${offer.id}/accept`, cTok), 200, "accept");

    // The other party never sees the contact: not in the job, the job list or /me.
    const seen = [
      await call("GET", `/api/jobs/${job.id}`, wTok),
      await call("GET", "/api/jobs", wTok),
      await call("GET", `/api/jobs/${job.id}`, cTok),
      await call("GET", "/api/jobs", cTok),
      await call("GET", "/api/me", wTok),
      await call("GET", `/api/workers/${workerId}`, cTok),
    ].map((r) => JSON.stringify(r.body));
    for (const text of seen) for (const leak of ["Ammi", "7654321", "Bhai Jan", "2345678", "emergency"]) expect(text).not.toContain(leak);
    expect(must(await call("GET", `/api/jobs/${job.id}`, wTok), 200, "worker job").job.location).toEqual({ lat: 33.6702, lng: 72.998 });

    // --- Only a party can raise it; admins cannot; positions are checked.
    must(await call("POST", `/api/jobs/${job.id}/sos`, otherTok, {}), 404, "stranger");
    must(await call("POST", `/api/jobs/${job.id}/sos`, admin, {}), 403, "admin raises");
    must(await call("POST", `/api/jobs/${job.id}/sos`, "", {}), 401, "signed out");
    must(await call("POST", "/api/jobs/999999/sos", cTok, {}), 404, "no such job");
    for (const bad of [{ lat: 91, lng: 73 }, { lat: 33, lng: -181 }, { lat: 33.6 }, { lng: 73 }, { lat: "33", lng: "73" }]) {
      must(await call("POST", `/api/jobs/${job.id}/sos`, cTok, bad), 400, `position ${JSON.stringify(bad)}`);
    }
    expect(must(await call("GET", "/api/admin/sos", admin), 200, "nothing stored yet").open).toEqual([]);

    // --- The customer raises it (no body at all); raising again updates the same alert.
    const logs: string[] = [];
    const spy = vi.spyOn(console, "info").mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
    const first = must(await call("POST", `/api/jobs/${job.id}/sos`, cTok), 201, "raise");
    const again = must(await call("POST", `/api/jobs/${job.id}/sos`, cTok, { lat: 33.7001, lng: 73.0502 }), 200, "raise again");
    expect(again.id).toBe(first.id);
    expect(Date.parse(again.raised_at)).toBeGreaterThanOrEqual(Date.parse(first.raised_at));
    // A raise without a position keeps the last one sent; tapping a few times is never refused.
    for (let i = 0; i < 3; i++) must(await call("POST", `/api/jobs/${job.id}/sos`, cTok, {}), 200, `tap ${i + 1}`);
    // The worker's own alert is a separate one.
    const fromWorker = must(await call("POST", `/api/jobs/${job.id}/sos`, wTok, {}), 201, "worker raises");
    expect(fromWorker.id).not.toBe(first.id);

    // The job itself is unchanged, and the other party sees nothing of it.
    const asWorker = must(await call("GET", `/api/jobs/${job.id}`, wTok), 200, "job after sos");
    expect(asWorker.job.status).toBe("confirmed");
    expect(JSON.stringify(asWorker)).not.toMatch(/alert|raised|33\.7001/i);

    // --- Admin only: the list and the action.
    for (const tok of [cTok, wTok, ""]) {
      expect((await call("GET", "/api/admin/sos", tok)).status).toBe(tok ? 403 : 401);
      expect((await call("POST", `/api/admin/sos/${first.id}/handle`, tok, {})).status).toBe(tok ? 403 : 401);
    }
    let list = must(await call("GET", "/api/admin/sos", admin), 200, "list");
    expect(list.open.map((a: { id: number }) => a.id)).toEqual([fromWorker.id, first.id]); // newest first
    expect(list.open[1]).toMatchObject({
      id: first.id,
      job: { id: job.id, trade: "carpenter", status: "confirmed" },
      raised_by: { id: customerId, role: "customer" },
      other: { id: workerId, role: "worker", name: "Rafiq" },
      emergency_contact: { name: "Ammi", phone: "+923007654321" },
      location: { lat: 33.7001, lng: 73.0502, source: "position" },
      handled_at: null,
    });
    // No position sent: the job address.
    expect(list.open[0]).toMatchObject({ raised_by: { id: workerId, role: "worker" }, location: { lat: 33.6702, lng: 72.998, source: "job" }, emergency_contact: { name: "Bhai Jan", phone: "+92512345678" } });

    // --- Mark handled (once), with a note; a new SOS afterwards is a new alert.
    must(await call("POST", `/api/admin/sos/${first.id}/handle`, admin, { note: "x".repeat(501) }), 400, "long note");
    const handled = must(await call("POST", `/api/admin/sos/${first.id}/handle`, admin, { note: " Called her, she is safe " }), 200, "handle");
    expect(handled).toMatchObject({ id: first.id, note: "Called her, she is safe", handled_by: { name: "t-admin" } });
    expect(handled.handled_at).toBeTruthy();
    expect(must(await call("POST", `/api/admin/sos/${first.id}/handle`, admin, {}), 409, "handle twice").error).toBe("already_handled");
    must(await call("POST", "/api/admin/sos/999999/handle", admin, {}), 404, "no such alert");
    list = must(await call("GET", "/api/admin/sos", admin), 200, "list after");
    expect(list.open.map((a: { id: number }) => a.id)).toEqual([fromWorker.id]);
    expect(list.handled[0]).toMatchObject({ id: first.id, note: "Called her, she is safe" });
    expect(must(await call("POST", `/api/jobs/${job.id}/sos`, cTok, {}), 201, "new sos after handling").id).not.toBe(first.id);

    // One log line per raise and per handling, with ids only.
    spy.mockRestore();
    const sosLogs = logs.filter((l) => l.startsWith("sos:"));
    expect(sosLogs.length).toBe(8);
    expect(sosLogs).toContain(`sos: alert ${first.id} handled by admin ${handled.handled_by.id}`);
    for (const l of sosLogs) for (const leak of ["7654321", "33.7", "73.05", "Ammi"]) expect(l).not.toContain(leak);

    // --- Finished jobs: no SOS (409).
    must(await call("POST", `/api/jobs/${job.id}/status`, cTok, { status: "cancelled" }), 200, "cancel");
    expect(must(await call("POST", `/api/jobs/${job.id}/sos`, wTok, {}), 409, "sos after cancel").error).toBe("job_not_active");
  });

  // The usual price for a trade picked by hand: the same range the AI path returns.
  it("price range for a trade", async () => {
    const tok = "dev:pr-cust";
    must(await call("POST", "/api/auth/session", tok, { role: "customer" }), 200, "session");
    await redis().del("price:mechanic", "price:ac_technician");
    const uid = must(await call("GET", "/api/me", tok), 200, "me").user.id;
    for (const p of [1000, 2000, 3000]) {
      await db().query(
        `INSERT INTO jobs (customer_id, worker_id, trade, description, urgency, lat, lng, status, agreed_price) VALUES ($1, $1, 'mechanic', 'x', 'now', 33.7, 73, 'completed', $2)`,
        [uid, p],
      );
    }
    expect(must(await call("GET", "/api/price-range?trade=mechanic", tok), 200, "range")).toEqual({ low: 1500, high: 2500, sample: 3 });
    expect(must(await call("GET", "/api/price-range?trade=ac_technician", tok), 200, "no range")).toBeNull();
    must(await call("GET", "/api/price-range?trade=astronaut", tok), 400, "bad trade");
    must(await call("GET", "/api/price-range", tok), 400, "no trade");
    must(await call("GET", "/api/price-range?trade=mechanic", ""), 401, "signed out");
  });
});
