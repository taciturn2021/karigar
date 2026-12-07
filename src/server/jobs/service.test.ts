import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { limits } from "../app";
import { IdentityService } from "../identity/service";
import { createApi } from "../platform/api";
import type { Principal } from "../platform/auth";
import { errNotFound } from "../platform/errors";
import { Media } from "../platform/media";
import { code, matchRoute, mkJob, mkOffer, mkUser, offerStatus, testDb, testRedis } from "../testutil";
import type { WorkerCard } from "../workers/service";
import { statusCancelled, statusCompleted, statusRequested } from "./booking";
import { acceptHandler, createHandler, getHandler, listHandler, postMessageHandler, rejectHandler, statusHandler } from "./http";
import { JobsService, type CreateInput, type Job, type JobsDeps, type Message } from "./service";

const card = (id: number, available: boolean): WorkerCard => ({
  id, name: "", trade: "plumber", area: null, years_exp: null, team_size: 1, photo_url: null, intro_audio_url: null, is_online: available,
  available, distance_km: null, rating_avg: null, jobs_done: 0, trust_summary: null, tags: [], verified: false,
});

// newEnv builds the service on a fresh schema with real users, fake worker cards and recording
// queue hooks; mod overrides any dependency.
async function newEnv(mod: Partial<JobsDeps> = {}) {
  const db = await testDb();
  const cards = new Map<number, WorkerCard>();
  const mediaDir = mkdtempSync(path.join(tmpdir(), "jobs-"));
  const calls = { created: [] as number[], voices: [] as number[], texts: [] as number[] };
  const svc = new JobsService({
    db,
    media: new Media(mediaDir),
    redis: null,
    users: new IdentityService(db, null),
    workers: { cards: async (ids) => new Map(ids.filter((i) => cards.has(i)).map((i) => [i, cards.get(i)!])) },
    reviewed: null,
    onJobCreated: async (id) => void calls.created.push(id),
    onVoiceMessage: async (id) => void calls.voices.push(id),
    onTextMessage: async (id) => void calls.texts.push(id),
    ...mod,
  });
  const setCard = (id: number, available: boolean) => cards.set(id, card(id, available));
  // worker creates a worker user with an available card.
  const worker = async () => {
    const id = await mkUser(db, "worker");
    setCard(id, true);
    return id;
  };
  const customer = () => mkUser(db, "customer");

  // HTTP through the same withApi wrapper the routes use. Tokens are "<userId>:<role>".
  const rdb = await testRedis();
  const authenticate = async (t: string): Promise<Principal> => {
    const [id, role] = t.split(":");
    return { userId: Number(id), role: role as Principal["role"] };
  };
  const withApi = createApi({ redis: () => rdb, authenticate, perIP: limits.perIP, userLimits: [limits.writes] });
  const routes: [string, string, ReturnType<typeof withApi>][] = [
    ["POST", "/api/jobs", withApi(createHandler(svc), { auth: true })],
    ["GET", "/api/jobs", withApi(listHandler(svc), { auth: true })],
    ["GET", "/api/jobs/:id", withApi(getHandler(svc), { auth: true })],
    ["POST", "/api/jobs/:id/messages", withApi(postMessageHandler(svc), { auth: true })],
    ["POST", "/api/jobs/:id/offers/:message_id/accept", withApi(acceptHandler(svc), { auth: true })],
    ["POST", "/api/jobs/:id/offers/:message_id/reject", withApi(rejectHandler(svc), { auth: true })],
    ["POST", "/api/jobs/:id/status", withApi(statusHandler(svc), { auth: true })],
  ];
  // req sends body as JSON, or as is when it is FormData or a string.
  const req = async (method: string, target: string, uid: number, role: string, body?: unknown) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${uid}:${role}` };
    let b: BodyInit | undefined;
    if (body instanceof FormData) b = body;
    else if (body !== undefined) {
      b = typeof body === "string" ? body : JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }
    for (const [m, pattern, h] of routes) {
      const params = m === method ? matchRoute(pattern, target) : null;
      if (params) {
        const res = await h(new Request("http://x" + target, { method, headers, body: b }), { params: Promise.resolve(params) });
        const text = await res.text();
        return { status: res.status, text, body: text ? JSON.parse(text) : null };
      }
    }
    throw new Error(`no route for ${method} ${target}`);
  };
  return { db, svc, calls, mediaDir, setCard, worker, customer, req };
}

const validInput = (worker: number): CreateInput => ({ worker_id: worker, trade: "plumber", description: "leaking tap", urgency: "now", lat: 33.7, lng: 73.0, photo_url: null, days: 1 });
const jp = (id: number, suffix = "") => `/api/jobs/${id}${suffix}`;

describe("create", () => {
  it("creates a requested job and calls the job hook", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const job = await e.svc.create(c, validInput(w));
    expect(job).toMatchObject({ status: statusRequested, customer: { id: c, role: "customer" }, worker: { id: w, trade: "plumber" }, reviewed: false });
    expect(Object.keys(job)).toEqual([
      "id", "customer", "worker", "trade", "description", "urgency", "photo_url", "status", "days", "agreed_price", "total_price", "start_code",
      "location", "brief_ur", "brief_audio_url", "created_at", "completed_at", "reviewed",
    ]);
    expect(job).toMatchObject({ days: 1, agreed_price: null, total_price: null });
    expect(job.created_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(e.calls.created).toEqual([job.id]);
  });

  it("validation", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const cases: [string, Partial<CreateInput>, string][] = [
      ["ok with photo", { photo_url: "/media/photo/a.jpg" }, ""],
      ["bad trade", { trade: "chef" }, "bad_request"],
      ["bad urgency", { urgency: "never" }, "bad_request"],
      ["empty description", { description: "   " }, "bad_request"],
      ["long description", { description: "a".repeat(1001) }, "bad_request"],
      ["bad lat", { lat: 91 }, "bad_request"],
      ["bad lng", { lng: -181 }, "bad_request"],
      ["bad photo", { photo_url: "http://evil/x.jpg" }, "bad_request"],
      ["self booking", { worker_id: c }, "bad_request"],
      ["30 days", { days: 30 }, ""],
      ["0 days", { days: 0 }, "bad_request"],
      ["31 days", { days: 31 }, "bad_request"],
      ["half a day", { days: 1.5 }, "bad_request"],
    ];
    for (const [name, mod, want] of cases) {
      expect(await code(e.svc.create(c, { ...validInput(w), ...mod })), name).toBe(want);
    }
  });

  it("worker states", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const noProfile = await mkUser(e.db, "worker");
    expect(await code(e.svc.create(c, validInput(noProfile)))).toBe("not_found");
    const busy = await e.worker();
    e.setCard(busy, false);
    expect(await code(e.svc.create(c, validInput(busy)))).toBe("worker_busy");
    expect(e.calls.created).toEqual([]);
  });

  it("POST /api/jobs", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    expect(await e.req("POST", "/api/jobs", w, "worker", validInput(w))).toMatchObject({ status: 403, body: { error: "forbidden" } });
    const res = await e.req("POST", "/api/jobs", c, "customer", validInput(w));
    expect(res.status, res.text).toBe(201);
    expect(res.body.id).toBeGreaterThan(0);
    expect(res.body.status).toBe(statusRequested);
    expect(await e.req("POST", "/api/jobs", c, "customer", "{")).toMatchObject({ status: 400, body: { error: "bad_request", message: "invalid JSON body" } });
    // Wrong JSON types are "invalid JSON body".
    for (const b of [{ ...validInput(w), worker_id: "5" }, { ...validInput(w), worker_id: 1.5 }, { ...validInput(w), lat: "33" }, { ...validInput(w), photo_url: 5 }, { ...validInput(w), days: "3" }]) {
      expect((await e.req("POST", "/api/jobs", c, "customer", b)).body.message).toBe("invalid JSON body");
    }
    // days is optional (one day) and checked when given.
    const noDays: Partial<CreateInput> = validInput(w);
    delete noDays.days;
    expect((await e.req("POST", "/api/jobs", c, "customer", noDays)).body.days).toBe(1);
    expect((await e.req("POST", "/api/jobs", c, "customer", { ...noDays, days: 31 })).body).toEqual({ error: "bad_request", message: "days must be 1 to 30" });
  });

  // A multi-day job: the offer is a daily rate, the total is rate × days, and days never change.
  it("days and total price", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const created = await e.req("POST", "/api/jobs", c, "customer", { ...validInput(w), days: 3 });
    expect(created.body).toMatchObject({ days: 3, agreed_price: null, total_price: null });
    const id: number = created.body.id;
    const offer = await e.req("POST", jp(id, "/messages"), w, "worker", { kind: "offer", offer_price: 1500 });
    const accepted = await e.req("POST", jp(id, `/offers/${offer.body.id}/accept`), c, "customer");
    expect(accepted.body).toMatchObject({ status: "confirmed", days: 3, agreed_price: 1500, total_price: 4500 });
    const startCode = (await e.svc.get(id, c)).job.start_code;
    await e.svc.setJobStatus(id, w, "in_progress", startCode);
    const done = await e.svc.setJobStatus(id, w, "completed");
    expect(done).toMatchObject({ days: 3, agreed_price: 1500, total_price: 4500 });
    expect((await e.svc.list(w))[0]).toMatchObject({ days: 3, total_price: 4500 });
  });
});

describe("list and get", () => {
  it("list", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const other = await e.customer();
    const j1 = await mkJob(e.db, c, w);
    const j2 = await mkJob(e.db, c, w);
    for (const uid of [c, w]) expect((await e.svc.list(uid)).map((j) => j.id)).toEqual([j2, j1]);
    expect(await e.svc.list(other)).toEqual([]);
    const res = await e.req("GET", "/api/jobs", other, "customer");
    expect([res.status, res.text.trim()]).toEqual([200, "[]"]);
  });

  it("get", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const stranger = await e.customer();
    const id = await mkJob(e.db, c, w);
    expect((await e.svc.get(id, c)).messages).toEqual([]);
    const m1 = await e.svc.postText(id, c, "hello");
    const m2 = await e.svc.postOffer(id, w, 1500);
    const { job, messages } = await e.svc.get(id, w);
    expect(job.id).toBe(id);
    expect(messages.map((m) => m.id)).toEqual([m1.id, m2.id]);
    expect(await code(e.svc.get(id, stranger))).toBe("not_found");
    expect(await code(e.svc.get(999999, c))).toBe("not_found");
    const res = await e.req("GET", jp(id), c, "customer");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(["job", "messages", "price_range"]);
    expect(res.body.price_range).toBeNull(); // no completed plumber jobs yet
    expect(res.body.messages).toHaveLength(2);
    expect(await e.req("GET", jp(id), stranger, "customer")).toMatchObject({ status: 404, body: { error: "not_found", message: "not found" } });
    for (const bad of ["abc", "0", "-1"]) {
      expect((await e.req("GET", `/api/jobs/${bad}`, c, "customer")).body).toEqual({ error: "bad_request", message: "invalid id" });
    }
  });
});

describe("messages", () => {
  it("text, offer and voice", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const id = await mkJob(e.db, c, w);

    let res = await e.req("POST", jp(id, "/messages"), c, "customer", { kind: "text", body: "  hi  " });
    expect(res.status, res.text).toBe(201);
    expect(res.body).toMatchObject({ kind: "text", body: "hi", sender_id: c, body_ur: null, speech_url: null });
    expect(Object.keys(res.body)).toEqual([
      "id", "job_id", "sender_id", "kind", "body", "audio_url", "body_ur", "speech_url", "suggested_price", "offer_price", "offer_status", "created_at",
    ]);

    res = await e.req("POST", jp(id, "/messages"), w, "worker", { kind: "offer", offer_price: 1500 });
    expect(res.status, res.text).toBe(201);
    expect(res.body).toMatchObject({ kind: "offer", offer_price: 1500, offer_status: "pending" });

    const fd = new FormData();
    fd.append("audio", new Blob(["fake audio"]), "note.webm");
    res = await e.req("POST", jp(id, "/messages"), c, "customer", fd);
    expect(res.status, res.text).toBe(201);
    const v = res.body as Message;
    expect(v).toMatchObject({ kind: "voice", body: null });
    expect(existsSync(new Media(e.mediaDir).path(v.audio_url!))).toBe(true);
    expect(e.calls.voices).toEqual([v.id]);

    // multipart without audio
    const empty = new FormData();
    empty.append("x", "y");
    expect(await e.req("POST", jp(id, "/messages"), c, "customer", empty)).toMatchObject({ status: 400, body: { message: "audio is required" } });
  });

  it("errors", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const stranger = await e.customer();
    const id = await mkJob(e.db, c, w);
    const post = (uid: number, body: unknown) => e.req("POST", jp(id, "/messages"), uid, "customer", body);
    expect((await post(stranger, { kind: "text", body: "hi" })).status).toBe(404);
    const bad: Record<string, unknown> = {
      "bad kind": { kind: "video" },
      "empty body": { kind: "text", body: "  " },
      "long body": { kind: "text", body: "x".repeat(2001) },
      "zero price": { kind: "offer", offer_price: 0 },
      "huge price": { kind: "offer", offer_price: 1_000_001 },
      "missing price": { kind: "offer" },
      "fractional price": { kind: "offer", offer_price: 10.5 },
    };
    for (const [name, body] of Object.entries(bad)) expect((await post(c, body)).status, name).toBe(400);

    // confirmed job: chat fine, offer 409 invalid_status
    await e.db.query("UPDATE jobs SET status = 'confirmed' WHERE id = $1", [id]);
    expect(await code(e.svc.postOffer(id, c, 1000))).toBe("invalid_status");
    expect(await code(e.svc.postText(id, c, "ok"))).toBe("");
    for (const st of ["completed", "cancelled"]) {
      await e.db.query("UPDATE jobs SET status = $2 WHERE id = $1", [id, st]);
      expect(await code(e.svc.postText(id, c, "late")), st).toBe("job_closed");
      expect(await code(e.svc.postOffer(id, c, 100)), st).toBe("job_closed");
      expect(await code(e.svc.postVoice(id, c, "/media/audio/x.webm")), st).toBe("job_closed");
    }
    expect(e.calls.voices).toEqual([]);
  });

  it("the text hook runs only for the customer's messages", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const id = await mkJob(e.db, c, w);
    const cm = await e.svc.postText(id, c, "hello");
    await e.svc.postText(id, w, "on my way");
    expect(e.calls.texts).toEqual([cm.id]);
  });
});

describe("offers and status over HTTP", () => {
  const accept = (job: number, offer: number) => jp(job, `/offers/${offer}/accept`);

  it("accept", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const id = await mkJob(e.db, c, w);
    const o1 = await mkOffer(e.db, id, w, 1500);
    const o2 = await mkOffer(e.db, id, w, 1800);
    const res = await e.req("POST", accept(id, o1), c, "customer");
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ status: "confirmed", agreed_price: 1500 });
    expect([await offerStatus(e.db, o1), await offerStatus(e.db, o2)]).toEqual(["accepted", "rejected"]);
    expect((await e.req("POST", jp(id, "/offers/abc/accept"), c, "customer")).body).toEqual({ error: "bad_request", message: "invalid message_id" });
    expect((await e.req("POST", accept(id, o2), w, "worker")).body.error).toBe("own_offer");
  });

  // The race through the HTTP handlers: exactly one 200, the other 409 worker_busy.
  it("accept race", async () => {
    const e = await newEnv();
    const w = await e.worker();
    for (let round = 0; round < 10; round++) {
      const calls = [];
      for (let i = 0; i < 2; i++) {
        const c = await e.customer();
        const j = await mkJob(e.db, c, w);
        calls.push({ job: j, offer: await mkOffer(e.db, j, w, 1500 + i * 300), user: c });
      }
      const results = await Promise.all(calls.map((cl) => e.req("POST", accept(cl.job, cl.offer), cl.user, "customer")));
      const ok = results.filter((r) => r.status === 200).length;
      const busy = results.filter((r) => r.status === 409 && r.body.error === "worker_busy").length;
      expect({ round, ok, busy }).toEqual({ round, ok: 1, busy: 1 });
      expect(results.find((r) => r.status === 409)!.body).toEqual({ error: "worker_busy", message: "this worker is already on another job" });
      await e.db.query("UPDATE jobs SET status = 'cancelled' WHERE worker_id = $1 AND status = 'confirmed'", [w]);
    }
  });

  it("reject", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const id = await mkJob(e.db, c, w);
    const o = await mkOffer(e.db, id, w, 1500);
    const res = await e.req("POST", jp(id, `/offers/${o}/reject`), c, "customer");
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ id: o, offer_status: "rejected" });
  });

  it("status", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const id = await mkJob(e.db, c, w);
    await e.db.query("UPDATE jobs SET status = 'in_progress' WHERE id = $1", [id]);
    expect(await e.req("POST", jp(id, "/status"), c, "customer", { status: "completed" })).toMatchObject({ status: 403, body: { error: "worker_only" } });
    const res = await e.req("POST", jp(id, "/status"), w, "worker", { status: "completed" });
    expect(res.status, res.text).toBe(200);
    expect(res.body.status).toBe(statusCompleted);
    expect(res.body.completed_at).toMatch(/Z$/);
    expect((await e.req("POST", jp(id, "/status"), w, "worker", { status: 5 })).body.message).toBe("invalid JSON body");
  });

  it("cancel rejects pending offers", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const id = await mkJob(e.db, c, w);
    const o = await mkOffer(e.db, id, w, 1500);
    expect((await e.svc.setJobStatus(id, c, statusCancelled)).status).toBe(statusCancelled);
    expect(await offerStatus(e.db, o)).toBe("rejected");
  });
});

// The start code: made when an offer is accepted, shown only to the customer while the job is
// confirmed, and needed by the worker to start. Wrong codes are limited per job.
describe("start code", () => {
  // confirmed books a job through the API and returns its id and the code the customer sees.
  async function confirmed(e: Awaited<ReturnType<typeof newEnv>>) {
    const c = await e.customer();
    const w = await e.worker();
    const id = await mkJob(e.db, c, w);
    const res = await e.req("POST", jp(id, `/offers/${await mkOffer(e.db, id, w, 1500)}/accept`), c, "customer");
    expect(res.status, res.text).toBe(200);
    return { c, w, id, code: res.body.start_code as string };
  }
  const start = (e: Awaited<ReturnType<typeof newEnv>>, id: number, uid: number, role: string, code?: unknown) =>
    e.req("POST", jp(id, "/status"), uid, role, code === undefined ? { status: "in_progress" } : { status: "in_progress", code });

  it("only the customer ever receives the code", async () => {
    const e = await newEnv();
    const { c, w, id, code: sc } = await confirmed(e);
    expect(sc).toMatch(/^\d{4}$/);
    expect((await e.db.query("SELECT start_code FROM jobs WHERE id = $1", [id])).rows[0].start_code).toBe(sc);

    // Customer: the code in the job detail and in the list.
    expect((await e.req("GET", jp(id), c, "customer")).body.job.start_code).toBe(sc);
    expect((await e.req("GET", "/api/jobs", c, "customer")).body[0].start_code).toBe(sc);

    // Worker: never, in any response they get (detail, list, a failed start), not even as text.
    const workerSaw = [
      await e.req("GET", jp(id), w, "worker"),
      await e.req("GET", "/api/jobs", w, "worker"),
      await start(e, id, w, "worker", sc === "0000" ? "1111" : "0000"),
    ];
    expect(workerSaw[0].body.job.start_code).toBeNull();
    expect(workerSaw[1].body[0].start_code).toBeNull();
    for (const r of workerSaw) expect(r.text).not.toContain(`"${sc}"`);

    // The worker accepting the customer's offer gets the job without the code.
    const c2 = await e.customer();
    const w2 = await e.worker();
    const id2 = await mkJob(e.db, c2, w2);
    const accepted = await e.req("POST", jp(id2, `/offers/${await mkOffer(e.db, id2, c2, 900)}/accept`), w2, "worker");
    expect(accepted.status, accepted.text).toBe(200);
    expect(accepted.body.start_code).toBeNull();
    expect((await e.req("GET", jp(id2), c2, "customer")).body.job.start_code).toMatch(/^\d{4}$/);

    // Once started the code is no longer sent, to anyone.
    const started = await start(e, id, w, "worker", sc);
    expect(started.status, started.text).toBe(200);
    expect(started.body.start_code).toBeNull();
    expect((await e.req("GET", jp(id), c, "customer")).body.job.start_code).toBeNull();
  });

  it("the worker starts only with the right code; the customer cannot start", async () => {
    const e = await newEnv();
    const { c, w, id, code: sc } = await confirmed(e);
    const wrong = sc === "0000" ? "0001" : "0000";
    expect(await start(e, id, c, "customer", sc)).toMatchObject({ status: 403, body: { error: "worker_only" } });
    expect(await start(e, id, w, "worker")).toMatchObject({ status: 400, body: { error: "wrong_code", message: "the start code is wrong" } });
    expect(await start(e, id, w, "worker", "")).toMatchObject({ status: 400, body: { error: "wrong_code" } });
    expect(await start(e, id, w, "worker", wrong)).toMatchObject({ status: 400, body: { error: "wrong_code" } });
    expect((await start(e, id, w, "worker", Number(sc))).body.message).toBe("invalid JSON body"); // a number is not the code
    expect((await e.req("GET", jp(id), c, "customer")).body.job.status).toBe("confirmed");
    const res = await start(e, id, w, "worker", sc);
    expect(res.status, res.text).toBe(200);
    expect(res.body.status).toBe("in_progress");
    // Completing and cancelling need no code.
    expect((await e.req("POST", jp(id, "/status"), w, "worker", { status: "completed" })).status).toBe(200);
  });

  it("5 wrong codes lock the job's start for a while, even with the right code", async () => {
    const rdb = await testRedis();
    const e = await newEnv({ redis: rdb });
    const { w, id, code: sc } = await confirmed(e);
    await rdb.del(`rl:startcode:${id}`); // ids restart per test schema; clear anything stale
    const wrong = sc === "0000" ? "0001" : "0000";
    for (let i = 0; i < 5; i++) expect((await start(e, id, w, "worker", wrong)).body.error, `try ${i + 1}`).toBe("wrong_code");
    expect(await start(e, id, w, "worker", sc)).toMatchObject({ status: 429, body: { error: "too_many_attempts" } });
    expect(await start(e, id, w, "worker", wrong)).toMatchObject({ status: 429 });
    // The limit is per job: another job is not affected.
    const other = await confirmed(e);
    await rdb.del(`rl:startcode:${other.id}`);
    expect((await start(e, other.id, other.w, "worker", other.code)).status).toBe(200);
    // When the window has passed (the bucket is gone), the right code works.
    await rdb.del(`rl:startcode:${id}`);
    expect((await start(e, id, w, "worker", sc)).status).toBe(200);
  });
});

describe("for other modules and the queue", () => {
  it("forReview and jobsDone", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w1 = await e.worker();
    const w2 = await e.worker();
    const j1 = await mkJob(e.db, c, w1);
    await mkJob(e.db, c, w1); // requested, not counted
    const j3 = await mkJob(e.db, c, w1);
    await e.db.query("UPDATE jobs SET status = 'completed' WHERE id = ANY($1)", [[j1, j3]]);
    expect(await e.svc.forReview(j1)).toEqual({ customerId: c, workerId: w1, status: statusCompleted });
    expect(await code(e.svc.forReview(999999))).toBe("not_found");
    const done = await e.svc.jobsDone([w1, w2]);
    expect([done.get(w1), done.get(w2) ?? 0]).toEqual([2, 0]);
    expect(await e.svc.jobsDone([])).toEqual(new Map());
  });

  it("priceRange", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const add = (trade: string, price: number, status: string) =>
      e.db.query(
        `INSERT INTO jobs (customer_id, worker_id, trade, description, urgency, lat, lng, status, agreed_price)
         VALUES ($1, $2, $3, 'x', 'now', 0, 0, $4, $5)`,
        [c, w, trade, status, price],
      );
    await add("plumber", 1000, "completed");
    await add("plumber", 1500, "completed");
    await add("plumber", 9999, "cancelled"); // ignored
    await add("carpenter", 700, "completed"); // other trade
    expect(await e.svc.priceRange("plumber")).toBeNull(); // two samples
    await add("plumber", 2000, "completed");
    await add("plumber", 2500, "completed");
    // percentile_cont: p25 = 1375 -> 1400, p75 = 2125 -> 2150 (halves round up)
    expect(await e.svc.priceRange("plumber")).toEqual({ low: 1400, high: 2150, sample: 4 });
  });

  it("priceRange is cached in Redis under price:<trade> for 5 minutes", async () => {
    const rdb = await testRedis();
    const e = await newEnv({ redis: rdb });
    const c = await e.customer();
    const w = await e.worker();
    await rdb.del("price:carpenter");
    expect(await e.svc.priceRange("carpenter")).toBeNull();
    expect(await rdb.get("price:carpenter")).toBe("null");
    const ttl = await rdb.ttl("price:carpenter");
    expect(ttl).toBeGreaterThan(290);
    expect(ttl).toBeLessThanOrEqual(300);
    for (const p of [1000, 2000, 3000]) {
      await e.db.query(
        `INSERT INTO jobs (customer_id, worker_id, trade, description, urgency, lat, lng, status, agreed_price) VALUES ($1, $2, 'carpenter', 'x', 'now', 0, 0, 'completed', $3)`,
        [c, w, p],
      );
    }
    expect(await e.svc.priceRange("carpenter")).toBeNull(); // still the cached value
    await rdb.del("price:carpenter");
    expect(await e.svc.priceRange("carpenter")).toEqual({ low: 1500, high: 2500, sample: 3 });
    expect(await rdb.get("price:carpenter")).toBe(`{"low":1500,"high":2500,"sample":3}`);
    // A value already in the cache is read as is.
    await rdb.set("price:mechanic", `{"low":500,"high":900,"sample":7}`);
    expect(await e.svc.priceRange("mechanic")).toEqual({ low: 500, high: 900, sample: 7 });
  });

  it("setBrief", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const id = await mkJob(e.db, c, w);
    await e.svc.setBrief(id, "ٹپکتا نل", "/media/audio/brief.mp3");
    const brief = async (j: number) => (await e.db.query("SELECT brief_ur, brief_audio_url FROM jobs WHERE id = $1", [j])).rows[0];
    expect(await brief(id)).toEqual({ brief_ur: "ٹپکتا نل", brief_audio_url: "/media/audio/brief.mp3" });
    const id2 = await mkJob(e.db, c, await e.worker());
    await e.svc.setBrief(id2, "صرف متن", ""); // empty audio: text only
    expect(await brief(id2)).toEqual({ brief_ur: "صرف متن", brief_audio_url: null });
    const job: Job = JSON.parse(JSON.stringify((await e.svc.get(id, c)).job));
    expect(job).toMatchObject({ brief_ur: "ٹپکتا نل", brief_audio_url: "/media/audio/brief.mp3" });
    await expect(e.svc.setBrief(999999, "x", "y")).rejects.toBe(errNotFound);
  });

  it("setMessageSpeech", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const id = await mkJob(e.db, c, w);
    const tm = await e.svc.postText(id, c, "tap is leaking");
    expect(JSON.parse(JSON.stringify(tm))).toMatchObject({ body_ur: null, speech_url: null });
    await e.svc.setMessageSpeech(tm.id, "نل ٹپک رہا ہے", "/media/audio/s.mp3");
    expect(await e.svc.messageByID(tm.id)).toMatchObject({ body_ur: "نل ٹپک رہا ہے", speech_url: "/media/audio/s.mp3" });
    // only text messages
    const v = await e.svc.postVoice(id, c, "/media/audio/v.webm");
    await expect(e.svc.setMessageSpeech(v.id, "x", "y")).rejects.toBe(errNotFound);
    await expect(e.svc.setMessageSpeech(await mkOffer(e.db, id, w, 1500), "x", "y")).rejects.toBe(errNotFound);
    await expect(e.svc.setMessageSpeech(999999, "x", "y")).rejects.toBe(errNotFound);
  });

  it("setTranscript", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await e.worker();
    const id = await mkJob(e.db, c, w);
    const v = await e.svc.postVoice(id, c, "/media/audio/v.webm");
    await e.svc.setTranscript(v.id, "twelve hundred", 1200);
    expect(await e.svc.messageByID(v.id)).toMatchObject({ body: "twelve hundred", suggested_price: 1200 });
    await expect(e.svc.setTranscript(999999, "x", null)).rejects.toBe(errNotFound);
  });

  it("reviewed flag", async () => {
    const e = await newEnv({ reviewed: async (ids) => new Set(ids) });
    const c = await e.customer();
    const id = await mkJob(e.db, c, await e.worker());
    expect((await e.svc.get(id, c)).job.reviewed).toBe(true);
  });

  it("a job whose worker has no card still builds", async () => {
    const e = await newEnv();
    const c = await e.customer();
    const w = await mkUser(e.db, "worker"); // no card
    const id = await mkJob(e.db, c, w);
    const { job } = await e.svc.get(id, c);
    expect(job.worker).toMatchObject({ id: w, tags: [], name: "", available: false });
    expect(job.reviewed).toBe(false);
  });

  it("jobRow and messageByID", async () => {
    const e = await newEnv();
    const w = await e.worker();
    const c = await e.customer();
    const job = await mkJob(e.db, c, w);
    const m = await e.svc.postText(job, c, "salam");
    expect(await e.svc.jobRow(job)).toMatchObject({ id: job, worker_id: w, description: "leaking tap" });
    expect(await e.svc.messageByID(m.id)).toMatchObject({ body: "salam", job_id: job });
    await expect(e.svc.jobRow(999999)).rejects.toBe(errNotFound);
    await expect(e.svc.messageByID(999999)).rejects.toBe(errNotFound);
  });
});
