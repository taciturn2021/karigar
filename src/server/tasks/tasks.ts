// Queue task handlers: each does its AI work and writes the result back through the module
// services. A thrown error makes the queue retry (see platform/queue.ts); UnrecoverableError marks a
// task that can never succeed.
import { UnrecoverableError } from "bullmq";
import type { BriefInput } from "../ai/urdu";
import { isBudget } from "../ai/gateway";
import type { JobsService } from "../jobs/service";
import { ApiError } from "../platform/errors";
import type { Media } from "../platform/media";
import { taskTypes } from "../platform/queue";
import type { ReviewsService } from "../reviews/service";
import type { WorkersService } from "../workers/service";

// The AI steps the handlers use (server/ai, or fakes in tests).
export type TaskAI = {
  transcribe(path: string): Promise<string>;
  hasPrice(text: string): Promise<boolean>;
  price(text: string): Promise<number | null>;
  urduMessage(text: string): Promise<string>;
  jobBrief(inp: BriefInput): Promise<string>;
  speak(text: string): Promise<{ audio: Uint8Array; ext: string }>;
  reviewTags(text: string): Promise<string[]>;
  trustSummary(reviews: string[]): Promise<string>;
};

export type TaskDeps = {
  jobs: Pick<JobsService, "messageByID" | "jobRow" | "setTranscript" | "setMessageSpeech" | "setBrief">;
  reviews: Pick<ReviewsService, "byJob" | "forWorker" | "setTags">;
  workers: Pick<WorkersService, "card" | "setTrustSummary">;
  media: Pick<Media, "path" | "saveBytes">;
  ai: TaskAI;
};

const isNotFound = (err: unknown): boolean => {
  for (let e = err; e instanceof Error; e = e.cause) {
    if (e instanceof ApiError && e.code === "not_found") return true;
  }
  return false;
};

const never = (msg: string, cause?: unknown) => new UnrecoverableError(cause === undefined ? msg : `${msg}: ${String(cause)}`);

// processTask runs the handler for one task. A bad payload, a deleted row or a used-up AI budget is
// never retried.
export async function processTask(d: TaskDeps, type: string, data: unknown): Promise<void> {
  const payload = JSON.stringify(data);
  const field = type === taskTypes.transcribe || type === taskTypes.speech ? "message_id" : "job_id";
  const id = data !== null && typeof data === "object" ? (data as Record<string, unknown>)[field] : undefined;
  if (!Number.isSafeInteger(id)) throw never(`${type} payload ${payload}: ${field} is not an integer`);
  try {
    switch (type) {
      case taskTypes.transcribe:
        return await transcribe(d, id as number);
      case taskTypes.speech:
        return await messageSpeech(d, id as number);
      case taskTypes.jobBrief:
        return await jobBrief(d, id as number);
      case taskTypes.reviewAnalyze:
        return await reviewAnalyze(d, id as number);
      default:
        throw never(`unknown task type ${type}`);
    }
  } catch (err) {
    if (err instanceof UnrecoverableError) throw err;
    if (isBudget(err)) {
      console.error(`task ${type} ${payload} dropped: ${String(err)}`);
      throw never(type, err);
    }
    if (isNotFound(err)) throw never(type, err);
    console.error(`task ${type} ${payload}:`, err);
    throw err;
  }
}

// transcribe: voice note -> transcript; if the decision model hears a price, the LLM extracts it as
// a one-tap offer suggestion.
export async function transcribe(d: TaskDeps, messageId: number): Promise<void> {
  const msg = await d.jobs.messageByID(messageId);
  if (msg.kind !== "voice" || msg.audio_url === null) throw never(`message ${messageId} is not a voice note`);
  let path: string;
  try {
    path = d.media.path(msg.audio_url);
  } catch (err) {
    throw never(`message ${messageId} audio`, err);
  }
  const text = await d.ai.transcribe(path);
  let price: number | null = null;
  if (text !== "") {
    // A failed price step must not hold back the transcript, so its errors are only logged.
    let has = false;
    try {
      has = await d.ai.hasPrice(text);
    } catch (err) {
      console.error(`message ${messageId} price check:`, err);
    }
    if (has) {
      try {
        price = await d.ai.price(text);
      } catch (err) {
        console.error(`message ${messageId} price extraction:`, err);
      }
    }
  }
  await d.jobs.setTranscript(messageId, text, price);
}

// messageSpeech: a customer's typed message (Urdu, Roman Urdu or English) -> Urdu script + its audio
// for the worker.
export async function messageSpeech(d: TaskDeps, messageId: number): Promise<void> {
  const msg = await d.jobs.messageByID(messageId);
  if (msg.kind !== "text" || msg.body === null || msg.body.trim() === "") throw never(`message ${messageId} has no text`);
  const ur = await d.ai.urduMessage(msg.body);
  let url: string;
  try {
    url = await speech(d, ur);
  } catch (err) {
    // Show the Urdu text now; the retry adds the audio (the text comes from the AI cache).
    await d.jobs.setMessageSpeech(messageId, ur, "");
    throw err;
  }
  await d.jobs.setMessageSpeech(messageId, ur, url);
}

// jobBrief: a new job -> short Urdu alert + its audio for the worker.
export async function jobBrief(d: TaskDeps, jobId: number): Promise<void> {
  const row = await d.jobs.jobRow(jobId);
  const inp: BriefInput = { trade: row.trade, urgency: row.urgency, distanceKm: null, days: row.days, description: row.description };
  try {
    const card = await d.workers.card(row.worker_id, { lat: row.lat, lng: row.lng });
    if (card) inp.distanceKm = card.distance_km;
  } catch {
    // the brief is written without the distance
  }
  const ur = await d.ai.jobBrief(inp);
  let url: string;
  try {
    url = await speech(d, ur);
  } catch (err) {
    await d.jobs.setBrief(jobId, ur, "");
    throw err;
  }
  await d.jobs.setBrief(jobId, ur, url);
}

// reviewAnalyze: review text and/or voice -> tags, then a fresh trust summary from the worker's reviews.
export async function reviewAnalyze(d: TaskDeps, jobId: number): Promise<void> {
  const rv = await d.reviews.byJob(jobId);
  let text = (rv.body ?? "").trim();
  if (rv.audio_url !== null) {
    let path: string;
    try {
      path = d.media.path(rv.audio_url);
    } catch (err) {
      throw never(`review ${jobId} audio`, err);
    }
    const spoken = await d.ai.transcribe(path);
    text = (text + "\n" + spoken).trim();
  }
  if (text !== "") {
    // stars only: nothing to tag
    await d.reviews.setTags(jobId, await d.ai.reviewTags(text));
  }

  const row = await d.jobs.jobRow(jobId);
  const all = await d.reviews.forWorker(row.worker_id); // abusive reviews are already excluded
  const lines = all.map((r) => {
    // The review just saved includes the voice transcript, which is not stored.
    const t = r.job_id === jobId ? text : (r.body ?? "");
    return `${r.rating}/5 (quality ${r.quality}, punctuality ${r.punctuality}, price ${r.price}): ${t.replaceAll("\n", " ")}`;
  });
  const summary = lines.length > 0 ? await d.ai.trustSummary(lines) : "";
  await d.workers.setTrustSummary(row.worker_id, summary);
}

// speech generates audio for Urdu text and stores it under /media/audio.
async function speech(d: TaskDeps, text: string): Promise<string> {
  const { audio, ext } = await d.ai.speak(text);
  return d.media.saveBytes("audio", ext, audio);
}
