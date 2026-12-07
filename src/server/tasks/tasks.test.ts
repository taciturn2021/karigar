// Queue task handlers with fake services and AI.
import { UnrecoverableError } from "bullmq";
import { describe, expect, it } from "vitest";
import type { BriefInput } from "../ai/urdu";
import type { Row } from "../jobs/booking";
import type { Message } from "../jobs/service";
import { errNotFound } from "../platform/errors";
import { taskTypes } from "../platform/queue";
import type { Review, WorkerCard } from "../workers/service";
import { jobBrief, messageSpeech, processTask, reviewAnalyze, transcribe, type TaskDeps } from "./tasks";

const message = (m: Partial<Message>): Message => ({
  id: 0,
  job_id: 1,
  sender_id: 1,
  kind: "text",
  body: null,
  audio_url: null,
  body_ur: null,
  speech_url: null,
  suggested_price: null,
  offer_price: null,
  offer_status: null,
  created_at: "",
  ...m,
});
const review = (r: Partial<Review>): Review => ({ job_id: 0, rating: 0, quality: 0, punctuality: 0, price: 0, body: null, audio_url: null, tags: [], created_at: "", ...r });

// fake implements every dependency and records what the handlers wrote back.
function fake(o: { msg?: Message; row?: Partial<Row>; review?: Review; reviews?: Review[]; hasPrice?: boolean; priceErr?: Error; speakErr?: Error } = {}) {
  const got = {
    transcript: null as string | null,
    price: null as number | null,
    speech: [] as [string, string][], // (bodyUr, url) per setMessageSpeech / setBrief call
    tags: null as string[] | null,
    summary: null as string | null,
    lines: [] as string[],
    brief: null as BriefInput | null,
  };
  const r = { id: 0, worker_id: 0, trade: "", urgency: "", description: "", lat: 0, lng: 0, days: 1, ...o.row } as Row;
  const d: TaskDeps = {
    jobs: {
      messageByID: async () => {
        if (!o.msg?.id) throw errNotFound;
        return o.msg;
      },
      jobRow: async () => r,
      setTranscript: async (_id, body, p) => {
        got.transcript = body;
        got.price = p;
      },
      setMessageSpeech: async (_id, ur, url) => void got.speech.push([ur, url]),
      setBrief: async (_id, ur, url) => void got.speech.push([ur, url]),
    },
    reviews: {
      byJob: async () => o.review ?? review({}),
      forWorker: async () => o.reviews ?? [],
      setTags: async (_id, tags) => void (got.tags = tags),
    },
    workers: {
      card: async () => ({ distance_km: 1.2 }) as WorkerCard,
      setTrustSummary: async (_id, s) => void (got.summary = s),
    },
    media: {
      path: (url) => "/disk" + url,
      saveBytes: async (kind, ext) => `/media/${kind}/x${ext}`,
    },
    ai: {
      transcribe: async (p) => "spoken:" + p,
      hasPrice: async () => {
        if (o.priceErr) throw o.priceErr;
        return o.hasPrice ?? false;
      },
      price: async () => 1500,
      urduMessage: async (t) => "اردو:" + t,
      jobBrief: async (inp) => {
        got.brief = inp;
        return "نیا کام";
      },
      speak: async () => {
        if (o.speakErr) throw o.speakErr;
        return { audio: Buffer.from("mp3"), ext: ".mp3" };
      },
      reviewTags: async () => ["on_time"],
      trustSummary: async (lines) => {
        got.lines = lines;
        return "Punctual.";
      },
    },
  };
  return { d, got };
}

describe("tasks", () => {
  it("transcribe with a price", async () => {
    const { d, got } = fake({ msg: message({ id: 7, kind: "voice", audio_url: "/media/audio/a.wav" }), hasPrice: true });
    await transcribe(d, 7);
    expect(got.transcript).toBe("spoken:/disk/media/audio/a.wav");
    expect(got.price).toBe(1500);
  });

  it("transcribe keeps the transcript when the price step fails", async () => {
    const { d, got } = fake({ msg: message({ id: 7, kind: "voice", audio_url: "/media/audio/a.wav" }), priceErr: new Error("jev down") });
    await transcribe(d, 7);
    expect(got.transcript, "transcript must still be saved").not.toBeNull();
    expect(got.price).toBeNull();
  });

  it("transcribe skips a non-voice message", async () => {
    const { d } = fake({ msg: message({ id: 7, kind: "text", body: "hi" }) });
    await expect(transcribe(d, 7)).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it("message speech", async () => {
    const { d, got } = fake({ msg: message({ id: 3, kind: "text", body: "bhai kitne paise?" }) });
    await messageSpeech(d, 3);
    expect(got.speech).toEqual([["اردو:bhai kitne paise?", "/media/audio/x.mp3"]]);
  });

  it("message speech saves the text when speech fails", async () => {
    const { d, got } = fake({ msg: message({ id: 3, kind: "text", body: "hello" }), speakErr: new Error("tts down") });
    await expect(messageSpeech(d, 3), "want an error so the queue retries the audio").rejects.toThrow("tts down");
    expect(got.speech).toHaveLength(1);
    expect(got.speech[0][0]).not.toBe("");
    expect(got.speech[0][1], "Urdu text must be saved without audio").toBe("");
  });

  it("job brief", async () => {
    const { d, got } = fake({ row: { id: 9, trade: "plumber", urgency: "now", description: "tank leak", worker_id: 4 } });
    await jobBrief(d, 9);
    expect(got.brief?.trade).toBe("plumber");
    expect(got.brief?.distanceKm).toBe(1.2);
    expect(got.speech[0]).toEqual(["نیا کام", "/media/audio/x.mp3"]);
  });

  it("job brief carries the number of days", async () => {
    const { d, got } = fake({ row: { id: 9, trade: "carpenter", urgency: "today", description: "wardrobe", worker_id: 4, days: 3 } });
    await jobBrief(d, 9);
    expect(got.brief?.days).toBe(3);
  });

  it("review analyze uses text and voice", async () => {
    const { d, got } = fake({
      review: review({ job_id: 9, rating: 5, body: "acha kaam", audio_url: "/media/audio/r.wav" }),
      row: { id: 9, worker_id: 4 },
      reviews: [
        review({ job_id: 9, rating: 5, quality: 5, punctuality: 5, price: 5, body: "acha kaam" }),
        review({ job_id: 2, rating: 2.7, quality: 3, punctuality: 1, price: 4 }),
      ],
    });
    await reviewAnalyze(d, 9);
    expect(got.tags).toEqual(["on_time"]);
    expect(got.summary).toBe("Punctual.");
    // The summary model gets the overall rating and the three parts of each review.
    expect(got.lines).toEqual([
      "5/5 (quality 5, punctuality 5, price 5): acha kaam spoken:/disk/media/audio/r.wav",
      "2.7/5 (quality 3, punctuality 1, price 4): ",
    ]);
  });

  it("review analyze with stars only", async () => {
    const { d, got } = fake({ review: review({ job_id: 9, rating: 4 }), row: { worker_id: 4 }, reviews: [review({ job_id: 9, rating: 4 })] });
    await reviewAnalyze(d, 9);
    expect(got.tags, "no tags for stars only").toBeNull();
    expect(got.summary, "the summary still refreshes").not.toBeNull();
  });

  it("handlers never retry a bad payload or a missing row", async () => {
    const { d } = fake();
    await expect(processTask(d, taskTypes.transcribe, "{bad"), "bad payload").rejects.toBeInstanceOf(UnrecoverableError);
    await expect(processTask(d, taskTypes.speech, { message_id: 5 }), "missing message").rejects.toBeInstanceOf(UnrecoverableError);
  });
});
