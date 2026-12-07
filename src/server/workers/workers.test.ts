import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { limits } from "../app";
import { meHandler } from "../identity/http";
import { IdentityService } from "../identity/service";
import { createApi } from "../platform/api";
import type { Principal } from "../platform/auth";
import { errNotFound } from "../platform/errors";
import { Media } from "../platform/media";
import { testDb, testRedis, noStats, noReviews, noPriceRange, noneVerified, noAdmins } from "../testutil";
import { detailHandler, saveProfileHandler, searchHandler, setOnlineHandler } from "./http";
import { WorkersService, type LatLng, type ProfileInput, type WorkerCard, type WorkersDeps } from "./service";

// Islamabad / Rawalpindi points.
const f6: LatLng = { lat: 33.7294, lng: 73.0758 };
const g10: LatLng = { lat: 33.6844, lng: 73.0145 };
const saddar: LatLng = { lat: 33.5973, lng: 73.0479 };

const wantErr = (status: number, code: string) => expect.objectContaining({ status, code });

const input = (trade: string, at: LatLng): ProfileInput => ({
  name: "Worker",
  trade,
  skills: ["a"],
  years_exp: null,
  area: null,
  lat: at.lat,
  lng: at.lng,
  intro_audio_url: null,
  team_size: null,
});

// newEnv builds the service on a fresh schema with empty stand-ins for stats, reviews and
// price range; mod overrides any dependency.
async function newEnv(mod: Partial<WorkersDeps> = {}) {
  const db = await testDb();
  const ids = new IdentityService(db, null);
  const setNames: string[] = [];
  const users: WorkersDeps["users"] = {
    basics: (i) => ids.basics(i),
    setName: async (id, name) => {
      setNames.push(name);
      await ids.setName(id, name);
    },
  };
  const svc = new WorkersService({
    db,
    media: new Media(mkdtempSync(path.join(tmpdir(), "workers-"))),
    users,
    stats: noStats,
    reviews: noReviews,
    priceRange: noPriceRange,
    verified: noneVerified,
    hidden: noAdmins,
    extract: null,
    ...mod,
  });
  let n = 0;
  const user = async (role: string): Promise<number> => {
    n++;
    const { rows } = await db.query<{ id: number }>(
      "INSERT INTO users (firebase_uid, role, name, photo_url) VALUES ($1, $2, $3, $4) RETURNING id",
      [`uid-${n}`, role, `User ${n}`, `https://img/${n}`],
    );
    return rows[0].id;
  };
  // worker creates a worker user with a profile; online sets is_online.
  const worker = async (trade: string, at: LatLng, online: boolean): Promise<number> => {
    const id = await user("worker");
    await svc.saveProfile(id, input(trade, at));
    if (online) await svc.setOnline(id, true);
    return id;
  };
  // busy gives the worker a confirmed job, which takes them out of available_workers.
  const busy = async (workerId: number) => {
    await db.query(
      `INSERT INTO jobs (customer_id, worker_id, trade, description, urgency, lat, lng, status)
       VALUES ($1, $2, 'plumber', 'leak', 'now', 33.7, 73.0, 'confirmed')`,
      [await user("customer"), workerId],
    );
  };
  return { db, svc, ids, setNames, user, worker, busy };
}

const idsOf = (cards: WorkerCard[]) => cards.map((c) => c.id);

describe("saveProfile", () => {
  it("inserts then updates", async () => {
    const e = await newEnv();
    const id = await e.user("worker");
    let card = await e.svc.saveProfile(id, {
      name: "  Ali Khan ",
      trade: "plumber",
      skills: ["pipes", " "],
      years_exp: 4,
      area: "F-6",
      lat: f6.lat,
      lng: f6.lng,
      intro_audio_url: "/media/audio/x.webm",
      team_size: null,
    });
    expect(card).toMatchObject({ id, name: "Ali Khan", trade: "plumber", years_exp: 4, team_size: 1, area: "F-6", intro_audio_url: "/media/audio/x.webm", is_online: false, available: false, tags: [] });
    expect(card.photo_url).toMatch(/^https:\/\/img\//); // falls back to the user's photo
    expect(Object.keys(card)).toEqual([
      "id", "name", "trade", "area", "years_exp", "team_size", "photo_url", "intro_audio_url", "is_online", "available",
      "distance_km", "rating_avg", "jobs_done", "trust_summary", "tags", "verified",
    ]);
    expect(card).toMatchObject({ distance_km: null, rating_avg: null, jobs_done: 0, trust_summary: null, verified: false });

    await e.svc.setOnline(id, true);
    card = await e.svc.saveProfile(id, { ...input("electrician", g10), name: "Ali K", skills: [] });
    expect(card).toMatchObject({ trade: "electrician", name: "Ali K", is_online: true, available: true, area: null, years_exp: null });
    expect((await e.db.query("SELECT count(*)::int AS n FROM worker_profiles")).rows[0].n).toBe(1);
    expect(e.setNames).toEqual(["Ali Khan", "Ali K"]);
  });

  // The profile editor sends skills [], lat/lng null (decoded as 0,0) and intro_audio_url null:
  // the stored skills, location and introduction must survive.
  it("an update that leaves out skills, location and introduction keeps the stored ones", async () => {
    const e = await newEnv();
    const id = await e.user("worker");
    await e.svc.saveProfile(id, { ...input("plumber", f6), skills: ["pipes", "geyser"], intro_audio_url: "/media/audio/intro.webm" });
    const card = await e.svc.saveProfile(id, { name: "Ali", trade: "electrician", skills: [], years_exp: 3, area: "G-10", lat: 0, lng: 0, intro_audio_url: null, team_size: null });
    expect(card).toMatchObject({ trade: "electrician", years_exp: 3, area: "G-10", intro_audio_url: "/media/audio/intro.webm" });
    const { rows } = await e.db.query("SELECT skills, lat, lng, intro_audio_url FROM worker_profiles WHERE user_id = $1", [id]);
    expect(rows[0]).toEqual({ skills: ["pipes", "geyser"], lat: f6.lat, lng: f6.lng, intro_audio_url: "/media/audio/intro.webm" });
    // Given values replace the stored ones.
    await e.svc.saveProfile(id, { ...input("plumber", g10), skills: ["tanks"], intro_audio_url: "/media/audio/new.webm" });
    const after = await e.db.query("SELECT skills, lat, lng, intro_audio_url FROM worker_profiles WHERE user_id = $1", [id]);
    expect(after.rows[0]).toEqual({ skills: ["tanks"], lat: g10.lat, lng: g10.lng, intro_audio_url: "/media/audio/new.webm" });
  });

  it("validation", async () => {
    const e = await newEnv();
    const id = await e.user("worker");
    const ok = (f: Partial<ProfileInput>) => ({ ...input("plumber", f6), ...f });
    const cases: Record<string, ProfileInput> = {
      "empty name": ok({ name: "   " }),
      "long name": ok({ name: "a".repeat(81) }),
      "bad trade": ok({ trade: "chef" }),
      "empty trade": ok({ trade: "" }),
      "lat high": ok({ lat: 90.5 }),
      "lat low": ok({ lat: -91 }),
      "lng high": ok({ lng: 181 }),
      "lng low": ok({ lng: -180.5 }),
      "years negative": ok({ years_exp: -1 }),
      "years too big": ok({ years_exp: 81 }),
      "too many skills": ok({ skills: Array.from({ length: 21 }, (_, i) => `s${i}`) }),
      "team of 0": ok({ team_size: 0 }),
      "team of 21": ok({ team_size: 21 }),
    };
    for (const [name, inp] of Object.entries(cases)) {
      await expect(e.svc.saveProfile(id, inp), name).rejects.toEqual(wantErr(400, "bad_request"));
    }
    expect(e.setNames).toEqual([]);
    // 80 characters (not bytes) is fine.
    expect((await e.svc.saveProfile(id, ok({ name: "é".repeat(80) }))).name).toBe("é".repeat(80));
  });
});

describe("team size", () => {
  it("defaults to 1, is set and kept when left out", async () => {
    const e = await newEnv();
    const id = await e.user("worker");
    expect((await e.svc.saveProfile(id, input("carpenter", f6))).team_size).toBe(1);
    expect((await e.svc.saveProfile(id, { ...input("carpenter", f6), team_size: 4 })).team_size).toBe(4);
    expect((await e.svc.saveProfile(id, input("carpenter", g10))).team_size).toBe(4); // null keeps it
    expect((await e.svc.saveProfile(id, { ...input("carpenter", f6), team_size: 1 })).team_size).toBe(1);
    expect((await e.svc.saveProfile(id, { ...input("carpenter", f6), team_size: 20 })).team_size).toBe(20);
    const other = await e.user("worker");
    expect((await e.svc.saveProfile(other, { ...input("carpenter", f6), team_size: 3 })).team_size).toBe(3);
  });
});

describe("setOnline", () => {
  it("toggles availability; no profile is 404", async () => {
    const e = await newEnv();
    await expect(e.svc.setOnline(await e.user("worker"), true)).rejects.toEqual(wantErr(404, "not_found"));
    const id = await e.worker("plumber", f6, false);
    expect(await e.svc.setOnline(id, true)).toMatchObject({ is_online: true, available: true });
    expect(await e.svc.setOnline(id, false)).toMatchObject({ is_online: false, available: false });
  });
});

describe("card and cards", () => {
  it("works", async () => {
    const e = await newEnv();
    const a = await e.worker("plumber", f6, true);
    const b = await e.worker("mechanic", g10, false);
    const noProfile = await e.user("worker");
    expect(await e.svc.card(noProfile)).toBeNull();
    const c = await e.svc.card(a, g10);
    expect(c!.distance_km).toBeGreaterThan(5);
    expect(c!.distance_km).toBeLessThan(10);
    const m = await e.svc.cards([a, b, noProfile]);
    expect(m.size).toBe(2);
    expect(m.get(a)).toMatchObject({ trade: "plumber", distance_km: null });
    expect(m.get(b)).toMatchObject({ trade: "mechanic", available: false });
    expect((await e.svc.cards([])).size).toBe(0);
  });
});

describe("search", () => {
  it("filters, orders and follows availability", async () => {
    const e = await newEnv();
    const wF6 = await e.worker("plumber", f6, true);
    const wG10 = await e.worker("electrician", g10, true);
    const wSad = await e.worker("plumber", saddar, true);
    await e.worker("plumber", g10, false); // offline
    const busy = await e.worker("plumber", g10, true);
    await e.busy(busy);

    // Ordered by distance.
    let got = await e.svc.search("", g10, 50);
    expect(idsOf(got)).toEqual([wG10, wF6, wSad]);
    expect(got[0].distance_km).toBeLessThanOrEqual(0.01);
    expect(got[1].distance_km!).toBeLessThanOrEqual(got[2].distance_km!);
    for (const c of got) expect(c).toMatchObject({ available: true, is_online: true, tags: [] });
    // The radius excludes far workers.
    expect(idsOf(await e.svc.search("", g10, 8))).toEqual([wG10, wF6]);
    // Trade filter.
    expect(idsOf(await e.svc.search("plumber", g10, 50))).toEqual([wF6, wSad]);
    await expect(e.svc.search("chef", null, 5)).rejects.toEqual(wantErr(400, "bad_request"));
    // No location lists all available workers by id, without distances.
    got = await e.svc.search("", null, 5);
    expect(idsOf(got)).toEqual([wF6, wG10, wSad]);
    for (const c of got) expect(c.distance_km).toBeNull();
    // Teams only: workers with helpers.
    await e.db.query("UPDATE worker_profiles SET team_size = 3 WHERE user_id = ANY($1)", [[wSad, busy]]);
    expect(idsOf(await e.svc.search("", g10, 50, true))).toEqual([wSad]);
    expect(idsOf(await e.svc.search("plumber", g10, 50))).toEqual([wF6, wSad]);
    // A busy worker is available again once the job completes.
    await e.db.query("UPDATE jobs SET status = 'completed' WHERE worker_id = $1", [busy]);
    expect(idsOf(await e.svc.search("", null, 5))).toEqual([wF6, wG10, wSad, busy]);
  });

  it("returns at most 50", async () => {
    const e = await newEnv();
    for (let i = 0; i < 51; i++) await e.worker("plumber", g10, true);
    expect(await e.svc.search("", g10, 5)).toHaveLength(50);
  });
});

describe("detail", () => {
  it("adds stats, reviews and price range", async () => {
    const tradesAsked: string[] = [];
    const e = await newEnv({
      stats: async (ids) => new Map(ids.map((id) => [id, { ratingAvg: 4.5, ratingParts: { quality: 4.8, punctuality: 4.2, price: 4.5 }, jobsDone: 7, tags: ["on_time"] }])),
      reviews: async () => [
        { job_id: 1, rating: 5, quality: 5, punctuality: 5, price: 5, body: "great", audio_url: null, tags: ["polite"], created_at: new Date().toISOString() },
      ],
      priceRange: async (trade) => {
        tradesAsked.push(trade);
        return { low: 500, high: 1500, sample: 12 };
      },
    });
    const id = await e.worker("plumber", f6, true);
    let d = await e.svc.detail(id, g10);
    expect(d).toMatchObject({
      rating_avg: 4.5, rating_parts: { quality: 4.8, punctuality: 4.2, price: 4.5 }, jobs_done: 7, tags: ["on_time"], available: true, price_range: { sample: 12 },
    });
    expect(d.reviews).toHaveLength(1);
    expect(d.reviews[0].rating).toBe(5);
    expect(d.distance_km).not.toBeNull();
    expect(tradesAsked).toEqual(["plumber"]);
    expect(Object.keys(d).slice(-3)).toEqual(["rating_parts", "reviews", "price_range"]);

    await expect(e.svc.detail(999999, null)).rejects.toEqual(wantErr(404, "not_found"));
    await e.busy(id);
    d = await e.svc.detail(id, null);
    expect(d).toMatchObject({ available: false, is_online: true });
  });

  it("with empty stand-ins: reviews [], price_range null, tags []", async () => {
    const e = await newEnv();
    const id = await e.worker("plumber", f6, false);
    const raw = JSON.parse(JSON.stringify(await e.svc.detail(id, null)));
    expect(raw).toMatchObject({ reviews: [], price_range: null, tags: [], name: "Worker", rating_avg: null, rating_parts: null, jobs_done: 0 });
  });

  it("a null reviews result becomes []", async () => {
    const e = await newEnv({ reviews: async () => null });
    expect((await e.svc.detail(await e.worker("plumber", f6, false), null)).reviews).toEqual([]);
  });
});

describe("setTrustSummary", () => {
  it("stores it; no profile is 404", async () => {
    const e = await newEnv();
    const w = await e.worker("plumber", { lat: 33.7, lng: 73.0 }, true);
    await e.svc.setTrustSummary(w, "Punctual and fair.");
    expect((await e.svc.card(w))!.trust_summary).toBe("Punctual and fair.");
    await e.svc.setTrustSummary(w, "");
    expect((await e.svc.card(w))!.trust_summary).toBeNull();
    await expect(e.svc.setTrustSummary(await e.user("worker"), "x")).rejects.toBe(errNotFound);
  });
});

// --- HTTP, through the same withApi wrapper the routes use ---

// Tokens are "<userId>:<role>"; the real token check is covered by the identity tests.
async function routes(svc: WorkersService) {
  const rdb = await testRedis();
  const authenticate = async (t: string): Promise<Principal> => {
    const [id, role] = t.split(":");
    return { userId: Number(id), role: role as Principal["role"] };
  };
  const withApi = createApi({ redis: () => rdb, authenticate, perIP: limits.perIP, userLimits: [limits.writes] });
  return {
    save: withApi(saveProfileHandler(svc), { auth: true }),
    online: withApi(setOnlineHandler(svc), { auth: true }),
    search: withApi(searchHandler(svc), { auth: true }),
    detail: (id: string) => (r: Request) => withApi(detailHandler(svc), { auth: true })(r, { params: Promise.resolve({ id }) }),
  };
}

function req(method: string, target: string, uid: number, role: string, body?: unknown) {
  const text = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = { Authorization: `Bearer ${uid}:${role}`, "CF-Connecting-IP": `198.51.100.${uid % 250}` };
  if (text !== undefined) Object.assign(headers, { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) });
  return new Request("http://x" + target, { method, headers, body: text });
}

async function check(res: Response, status: number, code = "") {
  const text = await res.text();
  expect(res.status, text).toBe(status);
  const body = JSON.parse(text);
  if (code) expect(body.error).toBe(code);
  return body;
}

describe("HTTP", () => {
  it("worker routes are forbidden to customers", async () => {
    const e = await newEnv();
    const r = await routes(e.svc);
    const cust = await e.user("customer");
    expect(await check(await r.save(req("PUT", "/api/workers/me", cust, "customer", input("plumber", f6))), 403)).toEqual({ error: "forbidden", message: "not allowed" });
    await check(await r.online(req("PUT", "/api/workers/me/online", cust, "customer", { is_online: true })), 403, "forbidden");
  });

  it("PUT /api/workers/me and /online", async () => {
    const e = await newEnv();
    const r = await routes(e.svc);
    const w = await e.user("worker");
    const c = await check(await r.save(req("PUT", "/api/workers/me", w, "worker", input("plumber", f6))), 200);
    expect(c).toMatchObject({ id: w, trade: "plumber" });
    expect(await check(await r.save(req("PUT", "/api/workers/me", w, "worker", input("chef", f6))), 400)).toEqual({ error: "bad_request", message: "invalid trade" });
    expect(await check(await r.save(req("PUT", "/api/workers/me", w, "worker", { ...input("plumber", f6), team_size: 21 })), 400)).toEqual({ error: "bad_request", message: "team_size must be 1 to 20" });
    expect((await check(await r.save(req("PUT", "/api/workers/me", w, "worker", { ...input("plumber", f6), team_size: 5 })), 200)).team_size).toBe(5);
    const on = await r.online(req("PUT", "/api/workers/me/online", w, "worker", { is_online: true }));
    expect(on.status).toBe(200);
    expect(await on.text()).toContain(`"is_online":true`);
    expect(await check(await r.online(req("PUT", "/api/workers/me/online", w, "worker", {})), 400)).toEqual({ error: "bad_request", message: "is_online is required" });
    await check(await r.online(req("PUT", "/api/workers/me/online", w, "worker", { is_online: null })), 400, "bad_request");
    // Wrong JSON types and bodies are "invalid JSON body".
    for (const b of ["{not json", "[]", `{"is_online":"yes"}`]) {
      expect(await check(await r.online(req("PUT", "/api/workers/me/online", w, "worker", b)), 400)).toEqual({ error: "bad_request", message: "invalid JSON body" });
    }
    for (const b of [{ ...input("plumber", f6), years_exp: 4.5 }, { ...input("plumber", f6), lat: "33" }, { ...input("plumber", f6), skills: "a" }, { ...input("plumber", f6), name: 5 }, { ...input("plumber", f6), team_size: 2.5 }, { ...input("plumber", f6), team_size: "4" }]) {
      expect((await check(await r.save(req("PUT", "/api/workers/me", w, "worker", b)), 400)).message).toBe("invalid JSON body");
    }
  });

  // The body the profile editor sends (src/screens/Profile.tsx).
  it("PUT /api/workers/me from the profile editor keeps location, skills and introduction", async () => {
    const e = await newEnv();
    const r = await routes(e.svc);
    const w = await e.user("worker");
    await check(await r.save(req("PUT", "/api/workers/me", w, "worker", { ...input("plumber", f6), skills: ["pipes"], intro_audio_url: "/media/audio/i.webm", team_size: 3 })), 200);
    const c = await check(
      await r.save(req("PUT", "/api/workers/me", w, "worker", { name: "Ali", trade: "plumber", skills: [], years_exp: 5, area: "F-6", lat: null, lng: null, intro_audio_url: null })),
      200,
    );
    expect(c).toMatchObject({ name: "Ali", years_exp: 5, area: "F-6", intro_audio_url: "/media/audio/i.webm", team_size: 3 });
    const { rows } = await e.db.query("SELECT skills, lat, lng FROM worker_profiles WHERE user_id = $1", [w]);
    expect(rows[0]).toEqual({ skills: ["pipes"], lat: f6.lat, lng: f6.lng });
  });

  it("GET /api/workers", async () => {
    const e = await newEnv();
    const r = await routes(e.svc);
    const cust = await e.user("customer");
    const empty = await r.search(req("GET", "/api/workers", cust, "customer"));
    expect(empty.status).toBe(200);
    expect((await empty.text()).trim()).toBe("[]");

    const wF6 = await e.worker("plumber", f6, true);
    await e.worker("plumber", saddar, true);
    const cards = await check(await r.search(req("GET", `/api/workers?trade=plumber&lat=${f6.lat}&lng=${f6.lng}&radius_km=5`, cust, "customer")), 200);
    expect(cards.map((c: WorkerCard) => c.id)).toEqual([wF6]);
    expect(cards[0].team_size).toBe(1);
    // team=1 lists teams only; team=0 or no team lists everyone.
    const team = await e.worker("plumber", f6, true);
    await e.db.query("UPDATE worker_profiles SET team_size = 4 WHERE user_id = $1", [team]);
    const near = `/api/workers?trade=plumber&lat=${f6.lat}&lng=${f6.lng}&radius_km=5`;
    expect((await check(await r.search(req("GET", near + "&team=1", cust, "customer")), 200)).map((c: WorkerCard) => [c.id, c.team_size])).toEqual([[team, 4]]);
    expect(await check(await r.search(req("GET", near + "&team=0", cust, "customer")), 200)).toHaveLength(2);
    expect(await check(await r.search(req("GET", near + "&team=yes", cust, "customer")), 400)).toEqual({ error: "bad_request", message: "team must be 0 or 1" });
    await e.db.query("UPDATE worker_profiles SET is_online = false WHERE user_id = $1", [team]);

    for (const q of ["radius_km=abc", "radius_km=0", "radius_km=-3", "radius_km=nan", "radius_km=1e999", "radius_km=%205", "lat=abc&lng=1", "lat=33.7", "lng=73", "lat=91&lng=0", "lat=0&lng=181", "lat=inf&lng=0"]) {
      await check(await r.search(req("GET", "/api/workers?" + q, cust, "customer")), 400, "bad_request");
    }
    expect((await check(await r.search(req("GET", "/api/workers?lat=1", cust, "customer")), 400)).message).toBe("lat and lng must be given together");
    expect((await check(await r.search(req("GET", "/api/workers?lat=x&lng=1", cust, "customer")), 400)).message).toBe("invalid lat or lng");
    expect((await check(await r.search(req("GET", "/api/workers?radius_km=0", cust, "customer")), 400)).message).toBe("invalid radius_km");
    // A huge radius is clamped to 50 km, as is "inf".
    for (const q of ["radius_km=9999", "radius_km=inf", "radius_km=1e3"]) {
      await check(await r.search(req("GET", "/api/workers?" + q, cust, "customer")), 200);
    }
    const far = await check(await r.search(req("GET", `/api/workers?lat=${g10.lat}&lng=${g10.lng}&radius_km=9999`, cust, "customer")), 200);
    expect(far).toHaveLength(2); // F-6 and Saddar are both within 50 km
    expect((await check(await r.search(req("GET", "/api/workers?trade=chef", cust, "customer")), 400)).message).toBe("invalid trade");
    // Workers can search too.
    await check(await r.search(req("GET", "/api/workers", wF6, "worker")), 200);
  });

  it("GET /api/workers/{id}", async () => {
    const e = await newEnv();
    const r = await routes(e.svc);
    const cust = await e.user("customer");
    const id = await e.worker("plumber", f6, true);
    const raw = await check(await r.detail(String(id))(req("GET", `/api/workers/${id}`, cust, "customer")), 200);
    expect(raw).toMatchObject({ trade: "plumber", reviews: [], price_range: null, distance_km: null });
    const near = await check(await r.detail(String(id))(req("GET", `/api/workers/${id}?lat=${g10.lat}&lng=${g10.lng}`, cust, "customer")), 200);
    expect(near.distance_km).toBeGreaterThan(5);
    await check(await r.detail(String(id))(req("GET", `/api/workers/${id}?lat=1`, cust, "customer")), 400, "bad_request");
    await check(await r.detail("999999")(req("GET", "/api/workers/999999", cust, "customer")), 404, "not_found");
    for (const bad of ["abc", "0", "-1", "me"]) {
      expect(await check(await r.detail(bad)(req("GET", `/api/workers/${bad}`, cust, "customer")), 400)).toEqual({ error: "bad_request", message: "invalid id" });
    }
  });

  it("GET /api/me carries the worker card, or null without a profile", async () => {
    const e = await newEnv();
    const rdb = await testRedis();
    const me = createApi({
      redis: () => rdb,
      authenticate: async (t) => ({ userId: Number(t), role: "worker" }),
      perIP: limits.perIP,
      userLimits: [limits.writes],
    })(meHandler(e.ids, (id) => e.svc.card(id)), { auth: true });
    const w = await e.user("worker");
    const get = () => me(new Request("http://x/api/me", { headers: { Authorization: `Bearer ${w}` } }));
    expect((await check(await get(), 200)).worker).toBeNull();
    await e.svc.saveProfile(w, input("plumber", f6));
    expect((await check(await get(), 200)).worker).toMatchObject({ id: w, trade: "plumber", name: "Worker", tags: [] });
  });
});
