import { describe, expect, it } from "vitest";
import { limits } from "../app";
import { createApi } from "../platform/api";
import { errNotFound } from "../platform/errors";
import { testDb, testRedis } from "../testutil";
import { meHandler, sessionHandler, type WorkerCardFunc } from "./http";
import { IdentityService } from "./service";
import { devVerifier, firebaseVerifier, verifierFromConfig, type Token, type Verifier } from "./verifier";

// fakeVerifier maps "tok:<uid>" to a fixed Token; extra holds explicit per-token overrides.
// It stands in for Firebase only; the database is real.
const fakeVerifier =
  (extra: Record<string, Partial<Token>> = {}): Verifier =>
  async (idToken) => {
    if (extra[idToken]) return { uid: "", email: "", phone: "", name: "", picture: "", ...extra[idToken] };
    if (!idToken.startsWith("tok:") || idToken.length === 4) throw new Error("bad token");
    const uid = idToken.slice(4);
    return { uid, email: `${uid}@x.test`, phone: "", name: `Name ${uid}`, picture: `https://img/${uid}` };
  };

const newSvc = async (extra?: Record<string, Partial<Token>>) => new IdentityService(await testDb(), fakeVerifier(extra));
const userCount = async (s: IdentityService) => (await s.db.query("SELECT count(*) AS n FROM users")).rows[0].n;
const wantErr = (status: number, code: string) => expect.objectContaining({ status, code });

describe("session", () => {
  it("creates the user", async () => {
    const s = await newSvc();
    const u = await s.session("tok:a", "worker");
    expect(u.id).toBeGreaterThan(0);
    expect(u).toMatchObject({ role: "worker", email: "a@x.test", name: "Name a", photo_url: "https://img/a", phone: null });
  });

  it("existing user keeps role", async () => {
    const s = await newSvc();
    const u1 = await s.session("tok:a", "worker");
    for (const role of ["customer", "", "admin"]) {
      const u2 = await s.session("tok:a", role);
      expect(u2).toMatchObject({ id: u1.id, role: "worker" });
    }
    expect(await userCount(s)).toBe(1);
  });

  it.each(["", "admin"])("invalid role %j for a new user is 400", async (role) => {
    const s = await newSvc();
    await expect(s.session("tok:new", role)).rejects.toEqual(wantErr(400, "bad_request"));
    expect(await userCount(s)).toBe(0);
  });

  it("bad token is 401 unauthorized", async () => {
    const s = await newSvc();
    for (const tok of ["", "garbage", "tok:"]) await expect(s.session(tok, "worker")).rejects.toEqual(wantErr(401, "unauthorized"));
    expect(await userCount(s)).toBe(0);
  });

  it("empty claims are stored as NULL", async () => {
    const s = await newSvc({ bare: { uid: "bare" } });
    const u = await s.session("bare", "customer");
    expect(u).toMatchObject({ email: null, name: null, photo_url: null });
    const { rows } = await s.db.query("SELECT email, name, photo_url FROM users WHERE id = $1", [u.id]);
    expect(rows[0]).toEqual({ email: null, name: null, photo_url: null });
    expect(JSON.parse(JSON.stringify(u))).toMatchObject({ email: null, name: null, photo_url: null });
  });

  it("phone sign-in", async () => {
    const s = await newSvc({ "phone-tok": { uid: "ph1", phone: "+923001234567" } });
    const u = await s.session("phone-tok", "worker");
    expect(JSON.stringify(u)).toContain(`"phone":"+923001234567"`);
    expect(u).toMatchObject({ email: null, name: null, photo_url: null });
    expect(JSON.stringify(await s.session("tok:g1", "customer"))).toContain(`"phone":null`);
  });

  it("concurrent first sign-ins create one user", async () => {
    const s = await newSvc();
    const users = await Promise.all(Array.from({ length: 10 }, () => s.session("tok:race", "worker")));
    expect(new Set(users.map((u) => u.id)).size).toBe(1);
    expect(await userCount(s)).toBe(1);
  });
});

describe("authenticate", () => {
  it("principal, no_session, unauthorized", async () => {
    const s = await newSvc();
    const u = await s.session("tok:a", "customer");
    expect(await s.authenticate("tok:a")).toEqual({ userId: u.id, role: "customer" });
    await expect(s.authenticate("tok:nosession")).rejects.toEqual(wantErr(401, "no_session"));
    for (const tok of ["", "bad"]) await expect(s.authenticate(tok)).rejects.toEqual(wantErr(401, "unauthorized"));
  });

  it("no verifier configured refuses everything", async () => {
    const s = new IdentityService(await testDb(), null);
    await expect(s.authenticate("dev:a")).rejects.toThrow(/no token verifier/);
    await expect(s.session("", "worker")).rejects.toEqual(wantErr(401, "unauthorized"));
  });
});

describe("basics, users, setName", () => {
  it("works", async () => {
    const s = await newSvc();
    const a = await s.session("tok:basics-a", "worker");
    await s.setName(a.id, "Akram");
    await expect(s.setName(999999, "x")).rejects.toBe(errNotFound);
    const b = await s.basics([a.id, 999999]);
    expect(b.size).toBe(1);
    expect(b.get(a.id)).toEqual({ name: "Akram", photo_url: "https://img/basics-a" });
    const us = await s.users([a.id, 424242]);
    expect(us.size).toBe(1);
    expect(us.get(a.id)).toMatchObject({ role: "worker", email: "basics-a@x.test" });
    await expect(s.get(424242)).rejects.toBe(errNotFound);
  });
});

// --- HTTP, through the same withApi wrapper the routes use ---

async function routes(s: IdentityService, card: WorkerCardFunc = async () => null) {
  const rdb = await testRedis();
  const withApi = createApi({ redis: () => rdb, authenticate: (t) => s.authenticate(t), perIP: limits.perIP, userLimits: [limits.writes] });
  return {
    session: withApi(sessionHandler(s, card), { limits: [limits.session] }),
    me: withApi(meHandler(s, card), { auth: true }),
  };
}

function req(method: string, target: string, token = "", body?: string, ip = "198.51.100.1") {
  const headers: Record<string, string> = { "CF-Connecting-IP": ip };
  // A real server request carries Content-Length from the wire; a test Request does not, so set it.
  if (body !== undefined) Object.assign(headers, { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)) });
  if (token) headers.Authorization = "Bearer " + token;
  return new Request("http://x" + target, { method, headers, body });
}

async function check(res: Response, status: number, code = "") {
  const text = await res.text();
  expect(res.status, text).toBe(status);
  const body = JSON.parse(text);
  if (code) expect(body.error).toBe(code);
  return body;
}

async function checkMe(res: Response, role: string) {
  const body = await check(res, 200);
  expect(body.worker).toBeNull();
  expect(Object.keys(body).sort()).toEqual(["user", "worker"]);
  expect(Object.keys(body.user).sort()).toEqual(["email", "id", "name", "phone", "photo_url", "role"]);
  expect(body.user).toMatchObject({ role, email: "a@x.test" });
  expect(typeof body.user.id).toBe("number");
  return body;
}

describe("HTTP", () => {
  it("POST /api/auth/session", async () => {
    const r = await routes(await newSvc());
    const r1 = await checkMe(await r.session(req("POST", "/api/auth/session", "tok:a", `{"role":"customer"}`)), "customer");
    // Existing user, no body.
    const r2 = await checkMe(await r.session(req("POST", "/api/auth/session", "tok:a")), "customer");
    expect(r2.user.id).toBe(r1.user.id);
    // No body but an empty body stream and no Content-Length, as Next.js passes it: still "no body".
    const empty = new Request("http://x/api/auth/session", {
      method: "POST",
      headers: { Authorization: "Bearer tok:a" },
      body: new ReadableStream({ start: (c) => c.close() }),
      duplex: "half",
    } as RequestInit);
    await checkMe(await r.session(empty), "customer");
    // A chunked empty body is invalid JSON, as in Go.
    const chunked = new Request("http://x/api/auth/session", { method: "POST", headers: { Authorization: "Bearer tok:a", "Transfer-Encoding": "chunked" }, body: "" });
    await check(await r.session(chunked), 400, "bad_request");
    // Invalid JSON, wrong shapes.
    for (const b of ["{not json", `{"role":5}`, "[]", `"x"`]) {
      await check(await r.session(req("POST", "/api/auth/session", "tok:a", b)), 400, "bad_request");
    }
    // New user: no body means no role.
    await check(await r.session(req("POST", "/api/auth/session", "tok:b")), 400, "bad_request");
    await check(await r.session(req("POST", "/api/auth/session", "tok:b", `{"role":"admin"}`)), 400, "bad_request");
    // Unauthenticated.
    await check(await r.session(req("POST", "/api/auth/session", "", `{"role":"customer"}`)), 401, "unauthorized");
    await check(await r.session(req("POST", "/api/auth/session", "bad", `{"role":"customer"}`)), 401, "unauthorized");
  });

  it("GET /api/me", async () => {
    const r = await routes(await newSvc());
    await checkMe(await r.session(req("POST", "/api/auth/session", "tok:a", `{"role":"worker"}`)), "worker");
    await checkMe(await r.me(req("GET", "/api/me", "tok:a")), "worker");
    await checkMe(await r.me(req("GET", "/api/me?token=tok:a")), "worker");
    expect(await check(await r.me(req("GET", "/api/me")), 401)).toEqual({ error: "unauthorized", message: "login required" });
    await check(await r.me(req("GET", "/api/me", "nope")), 401, "unauthorized");
    expect(await check(await r.me(req("GET", "/api/me", "tok:ghost")), 401)).toEqual({
      error: "no_session",
      message: "call POST /api/auth/session after signing in",
    });
  });

  it("worker card is passed through, and its failure is a 500", async () => {
    const s = await newSvc();
    let gotId = 0;
    const r = await routes(s, async (id) => {
      gotId = id;
      return { id: 1 };
    });
    for (const res of [await r.session(req("POST", "/api/auth/session", "tok:a", `{"role":"worker"}`)), await r.me(req("GET", "/api/me", "tok:a"))]) {
      const body = await check(res, 200);
      expect(body.worker).toEqual({ id: 1 });
      expect(gotId).toBe(body.user.id);
    }
    const failing = await routes(s, async () => {
      throw new Error("boom");
    });
    await check(await failing.session(req("POST", "/api/auth/session", "tok:a", `{"role":"worker"}`)), 500, "internal");
    await check(await failing.me(req("GET", "/api/me", "tok:a")), 500, "internal");
  });

  it("POST /api/auth/session is limited to 120 a minute per IP", async () => {
    const r = await routes(await newSvc());
    const ip = `203.0.113.${Math.floor(Math.random() * 250)}-${Date.now()}`;
    for (let i = 0; i < 120; i++) {
      expect((await r.session(req("POST", "/api/auth/session", "bad", undefined, ip))).status, `call ${i + 1}`).toBe(401);
    }
    const res = await r.session(req("POST", "/api/auth/session", "bad", undefined, ip));
    await check(res, 429, "rate_limited");
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    // Another IP and other routes are unaffected.
    expect((await r.session(req("POST", "/api/auth/session", "bad", undefined, ip + "-2"))).status).toBe(401);
    expect((await r.me(req("GET", "/api/me", "bad", undefined, ip))).status).toBe(401);
  });
});

// --- Verifiers (no database) ---

describe("devVerifier", () => {
  it("accepts dev:<uid> and passes everything else on", async () => {
    const v = devVerifier(fakeVerifier());
    expect(await v("dev:bob")).toMatchObject({ uid: "bob", name: "bob" });
    await expect(v("dev:")).rejects.toThrow(); // falls through to next, which rejects it
    expect((await v("tok:z")).uid).toBe("z");
    expect((await devVerifier(fakeVerifier({ "dev:": { uid: "fell" } }))("dev:")).uid).toBe("fell");
    const vn = devVerifier(null);
    expect((await vn("dev:bob")).uid).toBe("bob");
    for (const t of ["tok:z", "dev:", ""]) await expect(vn(t)).rejects.toThrow();
  });
});

describe("verifierFromConfig", () => {
  const pid = "hackathon-10-d0db1";
  it("dev tokens only with AUTH_DEV=1", async () => {
    expect(verifierFromConfig({ firebaseProjectId: "", googleCredentials: "", authDev: false })).toBeNull();
    const devOnly = verifierFromConfig({ firebaseProjectId: "", googleCredentials: "", authDev: true })!;
    expect((await devOnly("dev:a")).uid).toBe("a");
    const firebaseOnly = verifierFromConfig({ firebaseProjectId: pid, googleCredentials: "", authDev: false })!;
    await expect(firebaseOnly("dev:a")).rejects.toThrow();
    const both = verifierFromConfig({ firebaseProjectId: pid, googleCredentials: "", authDev: true })!;
    expect((await both("dev:a")).uid).toBe("a");
    await expect(both("not-a-token")).rejects.toThrow();
  });

  it("firebase verifier works without credentials and rejects garbage", async () => {
    await expect(firebaseVerifier(pid)("not-a-token")).rejects.toThrow();
    expect(() => firebaseVerifier("")).toThrow();
  });
});
