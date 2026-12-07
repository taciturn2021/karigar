// The contract between the API (which enqueues) and server/tasks (which handles), a BullMQ queue on
// the app's Redis. The API enqueues a task when something happens that needs slow AI work the user
// is not waiting on; each handler does its AI work and writes the result back through the module
// services:
//
//   message:transcribe  speech-to-text, "contains a price?", LLM price extraction -> jobs.setTranscript
//   message:speech      a customer's typed message rewritten in Urdu + speech      -> jobs.setMessageSpeech
//   job:brief           short Urdu job summary + its speech                        -> jobs.setBrief
//   review:analyze      transcript of a voice review, review tags                  -> reviews.setTags,
//                       then a new trust summary from the worker's reviews         -> workers.setTrustSummary
import { Queue } from "bullmq";
import type { Redis } from "ioredis";

export const queueName = "tasks";

export const taskTypes = {
  transcribe: "message:transcribe", // payload {message_id}: a voice message in job chat
  speech: "message:speech", // payload {message_id}: a customer's typed message, for the worker to hear
  jobBrief: "job:brief", // payload {job_id}: a newly created job
  reviewAnalyze: "review:analyze", // payload {job_id}: the job whose review was just saved
} as const;

// A task runs once and is retried 3 times with exponential backoff (15 s, 30 s, 60 s).
export const attempts = 4;
const backoff = { type: "exponential", delay: 15_000 };
// Finished tasks are removed (so the same object can be queued again); failed ones are kept for
// inspection for 90 days, at most 10,000.
const removeOnFail = { age: 90 * 24 * 3600, count: 10_000 };
// An enqueue gives up after this long, so a request never hangs while Redis is down.
const enqueueTimeoutMs = 2000;

export class TaskQueue {
  readonly queue: Queue;

  constructor(connection: Redis) {
    this.queue = new Queue(queueName, { connection });
    this.queue.on("error", (err) => console.error("queue:", err.message));
  }

  // enqueue adds a task. The job id makes enqueueing idempotent: a duplicate for the same object
  // while the first is still queued, running or failed is silently ignored.
  private async enqueue(type: string, id: number, payload: Record<string, number>): Promise<void> {
    const add = this.queue.add(type, payload, {
      jobId: `${type.replace(":", "-")}-${id}`,
      attempts,
      backoff,
      removeOnComplete: true,
      removeOnFail,
    });
    add.catch(() => {}); // a late failure after the timeout is not unhandled
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`enqueue ${type}: Redis did not answer within ${enqueueTimeoutMs} ms`)), enqueueTimeoutMs);
    });
    try {
      await Promise.race([add, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  // transcribe queues speech-to-text and price detection for a voice message.
  transcribe = (messageId: number) => this.enqueue(taskTypes.transcribe, messageId, { message_id: messageId });
  // speech queues Urdu text and speech of a customer's typed message, so the worker can listen to it.
  speech = (messageId: number) => this.enqueue(taskTypes.speech, messageId, { message_id: messageId });
  // jobBrief queues the short Urdu summary (text + speech) of a new job for the worker.
  jobBrief = (jobId: number) => this.enqueue(taskTypes.jobBrief, jobId, { job_id: jobId });
  // reviewAnalyze queues tagging of a new review and a refresh of the worker's trust summary.
  reviewAnalyze = (jobId: number) => this.enqueue(taskTypes.reviewAnalyze, jobId, { job_id: jobId });

  close = () => this.queue.close();
}
