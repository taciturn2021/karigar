import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { limits, problemClassify } from "../app";

// The app wiring without AI_GATEWAY_API_KEY: no AI.
vi.stubEnv("AI_GATEWAY_API_KEY", "");
import { createApi } from "../platform/api";
import { Media } from "../platform/media";
import { testRedis, noPriceRange } from "../testutil";
import { describeHandler } from "./http";
import { ProblemsService, type Classification, type ClassifyFunc, type ProblemInput, type ProblemsDeps } from "./service";

type Files = { audio?: boolean; photo?: boolean };

function req(text: string, f: Files = {}, role = "customer", uid = 1) {
  const fd = new FormData();
  if (text) fd.append("text", text);
  if (f.audio) fd.append("audio", new Blob(["fake audio"]), "clip.webm");
  if (f.photo) fd.append("photo", new Blob(["fake photo"]), "pic.jpg");
  return new Request("http://x/api/problems", { method: "POST", body: fd, headers: { Authorization: `Bearer ${uid}:${role}`, "CF-Connecting-IP": "198.51.100.9" } });
}

// do runs the request through withApi like the route does. Missing deps default to the app's
// wiring without AI and to no price range.
async function run(d: Partial<ProblemsDeps>, r: Request) {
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
  const media = d.media ?? new Media(mkdtempSync(path.join(tmpdir(), "problems-")));
  const svc = new ProblemsService({ media, classify: problemClassify(), priceRange: noPriceRange, ...d });
  const res = await withApi(describeHandler(svc), { auth: true, limits: [limits.ai] })(r);
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
}

const cls = (c: Partial<Classification>): Classification => ({ trade: null, tradeConfidence: 0, urgency: "", description: "", ...c });
const classifyWith = (c: Partial<Classification>): ClassifyFunc => async () => cls(c);

describe("POST /api/problems", () => {
  it("text only", async () => {
    let got: ProblemInput | null = null;
    let priceTrade = "";
    const res = await run(
      {
        classify: async (inp) => {
          got = inp;
          return cls({ trade: "plumber", tradeConfidence: 0.9, urgency: "today", description: "Leaking tap" });
        },
        priceRange: async (trade) => {
          priceTrade = trade;
          return { low: 500, high: 1500, sample: 12 };
        },
      },
      req("  my tap leaks  "),
    );
    expect(res.status, res.text).toBe(200);
    expect(got).toEqual({ text: "my tap leaks", audioPath: "", photoPath: "" });
    expect(res.body).toEqual({ trade: "plumber", trade_confidence: 0.9, urgency: "today", description: "Leaking tap", photo_url: null, price_range: { low: 500, high: 1500, sample: 12 } });
    expect(Object.keys(res.body)).toEqual(["trade", "trade_confidence", "urgency", "description", "photo_url", "price_range"]);
    expect(priceTrade).toBe("plumber");
  });

  it("audio and photo", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "problems-"));
    let got: ProblemInput | null = null;
    const res = await run(
      {
        media: new Media(dir),
        classify: async (inp) => {
          got = inp;
          for (const p of [inp.audioPath, inp.photoPath]) expect(existsSync(p), "file on disk at classify time").toBe(true);
          return cls({ trade: "electrician", tradeConfidence: 0.8, urgency: "now" });
        },
      },
      req("", { audio: true, photo: true }),
    );
    expect(res.status, res.text).toBe(200);
    expect(got!.audioPath.startsWith(dir) && got!.photoPath.startsWith(dir) && got!.text === "").toBe(true);
    expect(res.body.photo_url).toMatch(/^\/media\/photo\//);
    expect(existsSync(new Media(dir).path(res.body.photo_url))).toBe(true);
  });

  it("nothing sent is 400", async () => {
    const res = await run({}, req("   "));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "bad_request", message: "describe the problem by voice, text or photo" });
  });

  it("text too long is 400; 1000 characters pass", async () => {
    const long = await run({}, req("x".repeat(1001)));
    expect(long.status).toBe(400);
    expect(long.body.message).toBe("text is too long (max 1000 characters)");
    expect((await run({}, req("خ".repeat(1000)))).status).toBe(200);
  });

  it("worker is forbidden", async () => {
    const res = await run({}, req("hi", {}, "worker"));
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "forbidden", message: "not allowed" });
  });

  it("an unsupported photo is 400", async () => {
    const fd = new FormData();
    fd.append("photo", new Blob(["x"]), "x.exe");
    const r = new Request("http://x/api/problems", { method: "POST", body: fd, headers: { Authorization: "Bearer 1:customer" } });
    const res = await run({}, r);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("unsupported file type");
  });

  // The no-AI fallback: trade null, urgency now, the customer's text as description, no price range.
  const checkFallback = (res: Awaited<ReturnType<typeof run>>) => {
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ trade: null, trade_confidence: 0, urgency: "now", description: "fan broken", photo_url: null, price_range: null });
  };

  it("classify absent (the app wiring without a key)", async () => {
    checkFallback(await run({ classify: null }, req("fan broken")));
    checkFallback(await run({}, req("fan broken")));
  });

  it("classify error", async () => {
    let priceCalled = false;
    const res = await run(
      {
        classify: async () => Promise.reject(new Error("gateway down")),
        priceRange: async () => {
          priceCalled = true;
          return null;
        },
      },
      req("fan broken"),
    );
    checkFallback(res);
    expect(priceCalled).toBe(false);
  });

  it.each<[string, Partial<Classification>, Record<string, unknown>]>([
    ["invalid trade", { trade: "astronaut", tradeConfidence: 0.95, urgency: "now" }, { trade: null, trade_confidence: 0 }],
    ["invalid urgency", { urgency: "whenever" }, { urgency: "now" }],
    ["flexible urgency kept", { urgency: "flexible" }, { urgency: "flexible" }],
    ["confidence clamped high", { trade: "mechanic", tradeConfidence: 1.7 }, { trade_confidence: 1 }],
    ["confidence clamped low", { trade: "mechanic", tradeConfidence: -0.3 }, { trade_confidence: 0 }],
    ["confidence NaN", { trade: "mechanic", tradeConfidence: NaN }, { trade_confidence: 0 }],
    ["low confidence returned as is", { trade: "carpenter", tradeConfidence: 0.4 }, { trade: "carpenter", trade_confidence: 0.4 }],
    ["empty description falls back to text", { description: "   " }, { description: "fan broken" }],
  ])("sanitize: %s", async (_n, c, want) => {
    const res = await run({ classify: classifyWith(c) }, req("fan broken"));
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject(want);
  });

  it("a price range error leaves price_range null", async () => {
    const res = await run(
      { classify: classifyWith({ trade: "plumber", tradeConfidence: 0.9, urgency: "now" }), priceRange: async () => Promise.reject(new Error("db down")) },
      req("tap"),
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ trade: "plumber", price_range: null });
  });

  it("price range is not asked for without a trade", async () => {
    let called = false;
    const res = await run(
      {
        classify: classifyWith({ trade: "astronaut", tradeConfidence: 0.9 }),
        priceRange: async () => {
          called = true;
          return null;
        },
      },
      req("tap"),
    );
    expect(res.status).toBe(200);
    expect(res.body.price_range).toBeNull();
    expect(called).toBe(false);
  });
});
