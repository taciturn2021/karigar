import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { limits, onboardExtract } from "../app";

// The app wiring without AI_GATEWAY_API_KEY: no AI.
vi.stubEnv("AI_GATEWAY_API_KEY", "");
import { createApi } from "../platform/api";
import { Media } from "../platform/media";
import { testRedis, noStats, noReviews, noPriceRange, noneVerified, noAdmins } from "../testutil";
import { onboardHandler } from "./http";
import { sanitize, WorkersService, type ExtractFunc, type Extracted, type OnboardAnswer } from "./service";

const ex = (e: Partial<Extracted>): Extracted => ({ profile: {}, confidence: 0, transcript: "", ...e });

describe("sanitize", () => {
  const many = Array.from({ length: 30 }, (_, i) => `skill${i}`);
  const cases: [string, Extracted, (a: OnboardAnswer) => void][] = [
    ["trim and blank", ex({ profile: { name: "  Ali ", area: "   " }, transcript: " hi " }), (a) => {
      expect(a.profile.name).toBe("Ali");
      expect(a.profile).not.toHaveProperty("area");
      expect(a.transcript).toBe("hi");
    }],
    ["name 80 ok", ex({ profile: { name: "é".repeat(80) } }), (a) => expect(a.profile.name).toBe("é".repeat(80))],
    ["name too long", ex({ profile: { name: "é".repeat(81) } }), (a) => expect(a.profile).not.toHaveProperty("name")],
    ["area too long", ex({ profile: { area: "é".repeat(121) } }), (a) => expect(a.profile).not.toHaveProperty("area")],
    ["invalid trade", ex({ profile: { trade: "astronaut" } }), (a) => expect(a.profile).not.toHaveProperty("trade")],
    ["valid trade", ex({ profile: { trade: " plumber " } }), (a) => expect(a.profile.trade).toBe("plumber")],
    ["years -1", ex({ profile: { years_exp: -1 } }), (a) => expect(a.profile).not.toHaveProperty("years_exp")],
    ["years 81", ex({ profile: { years_exp: 81 } }), (a) => expect(a.profile).not.toHaveProperty("years_exp")],
    ["years 0", ex({ profile: { years_exp: 0 } }), (a) => expect(a.profile.years_exp).toBe(0)],
    ["years 80", ex({ profile: { years_exp: 80 } }), (a) => expect(a.profile.years_exp).toBe(80)],
    ["skills dedupe", ex({ profile: { skills: ["Wiring", " wiring", "", "  ", "Fans", "FANS"] } }), (a) => expect(a.profile.skills).toEqual(["Wiring", "Fans"])],
    ["skills cap 20", ex({ profile: { skills: many } }), (a) => {
      expect(a.profile.skills).toHaveLength(20);
      expect(a.profile.skills![19]).toBe("skill19");
    }],
    ["skills all blank is absent", ex({ profile: { skills: [" ", ""] } }), (a) => expect(a.profile).not.toHaveProperty("skills")],
    ["confidence NaN", ex({ confidence: NaN }), (a) => expect(a.confidence).toBe(0)],
    ["confidence 1.7", ex({ confidence: 1.7 }), (a) => expect(a.confidence).toBe(1)],
    ["confidence -0.2", ex({ confidence: -0.2 }), (a) => expect(a.confidence).toBe(0)],
  ];
  it.each(cases)("%s", (_name, e, want) => {
    const a = sanitize("name", e, "/media/audio/x.webm");
    expect(a.field).toBe("name");
    expect(a.audio_url).toBe("/media/audio/x.webm");
    want(a);
  });

  it("empty profile JSON", () => {
    expect(JSON.stringify(sanitize("trade", ex({}), "/media/audio/x.webm"))).toBe(
      `{"field":"trade","profile":{},"confidence":0,"transcript":"","audio_url":"/media/audio/x.webm"}`,
    );
  });
});

// onboardReq builds a multipart request. An empty field or audio=false omits that part.
function onboardReq(audio: boolean, field: string, token = "1:worker") {
  const fd = new FormData();
  if (audio) fd.append("audio", new Blob(["fake audio bytes"]), "clip.webm");
  if (field) fd.append("field", field);
  return new Request("http://x/api/workers/onboard", { method: "POST", body: fd, headers: { Authorization: "Bearer " + token, "CF-Connecting-IP": "198.51.100.7" } });
}

// onboardSvc needs no database: onboarding saves nothing.
function onboardSvc(extract: ExtractFunc | null) {
  const dir = mkdtempSync(path.join(tmpdir(), "onboard-"));
  const svc = new WorkersService({
    db: null as never,
    media: new Media(dir),
    users: null as never,
    stats: noStats,
    reviews: noReviews,
    priceRange: noPriceRange,
    verified: noneVerified,
    hidden: noAdmins,
    extract,
  });
  return { svc, dir };
}

const countFiles = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).length;

async function route(svc: WorkersService) {
  const rdb = await testRedis();
  const withApi = createApi({
    redis: () => rdb,
    authenticate: async (t) => {
      const [id, role] = t.split(":");
      return { userId: Number(id), role: role as "worker" | "customer" };
    },
    perIP: limits.perIP,
    userLimits: [limits.writes],
  });
  return withApi(onboardHandler(svc), { auth: true, limits: [limits.ai] });
}

describe("onboard", () => {
  it("saves the audio and returns the sanitized reading", async () => {
    let got = { path: "", field: "" };
    const { svc, dir } = onboardSvc(async (p, field) => {
      got = { path: p, field };
      expect(existsSync(p), "audio on disk at extract time").toBe(true);
      return { profile: { trade: "electrician" }, confidence: 0.9, transcript: "bijli ka kaam" };
    });
    const a = await svc.onboard(1, onboardReq(true, "trade"));
    expect(got.field).toBe("trade");
    expect(got.path.startsWith(dir)).toBe(true);
    expect(a).toMatchObject({ field: "trade", profile: { trade: "electrician" }, confidence: 0.9, transcript: "bijli ka kaam" });
    expect(a.audio_url).toMatch(/^\/media\/audio\/[0-9a-f]{32}\.webm$/);
    expect(existsSync(new Media(dir).path(a.audio_url))).toBe(true);
  });

  it.each([["missing", ""], ["invalid", "salary"]])("%s field is 400 and saves nothing", async (_n, field) => {
    const { svc, dir } = onboardSvc(null);
    await expect(svc.onboard(1, onboardReq(true, field))).rejects.toEqual(
      expect.objectContaining({ status: 400, code: "bad_request", message: "field must be name, trade, area or years_exp" }),
    );
    expect(countFiles(dir)).toBe(0);
  });

  it("missing audio is 400", async () => {
    const { svc } = onboardSvc(null);
    await expect(svc.onboard(1, onboardReq(false, "name"))).rejects.toEqual(expect.objectContaining({ status: 400, message: "audio is required" }));
  });

  it("not multipart is 400 invalid upload", async () => {
    const { svc } = onboardSvc(null);
    const r = new Request("http://x/", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
    await expect(svc.onboard(1, r)).rejects.toEqual(expect.objectContaining({ status: 400, message: "invalid upload" }));
  });

  it.each<[string, ExtractFunc | null]>([
    ["error", async () => Promise.reject(new Error("gateway down"))],
    ["no AI (the app wiring without a key)", onboardExtract()],
  ])("extract %s still answers, with an empty profile", async (_n, fn) => {
    const { svc } = onboardSvc(fn);
    const res = await (await route(svc))(onboardReq(true, "name"));
    const text = await res.text();
    expect(res.status, text).toBe(200);
    const a = JSON.parse(text);
    expect(a).toMatchObject({ field: "name", profile: {}, confidence: 0, transcript: "" });
    expect(a.audio_url).not.toBe("");
    expect(text).toContain(`"profile":{}`);
  });

  it("customer is forbidden", async () => {
    const { svc, dir } = onboardSvc(null);
    const res = await (await route(svc))(onboardReq(true, "name", "2:customer"));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden", message: "not allowed" });
    expect(countFiles(dir)).toBe(0);
  });

  it("is limited to 20 a minute per user", async () => {
    const { svc } = onboardSvc(null);
    const r = await route(svc);
    const uid = 100000 + Math.floor(Math.random() * 1e6);
    for (let i = 0; i < 20; i++) expect((await r(onboardReq(false, "name", `${uid}:worker`))).status, `call ${i + 1}`).toBe(400);
    const res = await r(onboardReq(false, "name", `${uid}:worker`));
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe("rate_limited");
  });
});
