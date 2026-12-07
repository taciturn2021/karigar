// The queue consumer, started from server/startup.ts when RUN_WORKER=1: the same image runs either
// as the API (app) or as the background worker, like the Go binary's api and worker modes.
import { UnrecoverableError, Worker } from "bullmq";
import { taskDeps } from "../app";
import { config } from "../platform/config";
import { attempts, queueName } from "../platform/queue";
import { newRedis } from "../platform/redis";
import { processTask } from "./tasks";

export function startWorker(): void {
  // The worker uses the same services as the API, so task results go through the same validation.
  const deps = taskDeps();
  let worker: Worker | null = null;
  if (!deps) {
    // No consumer at all: a running one would fail every task; leave them queued.
    console.warn("WARNING: AI_GATEWAY_API_KEY is not set; AI tasks stay queued until a worker with a key runs");
  } else {
    const c = config();
    // Blocking reads need a connection without the 2 s command timeout and with unlimited retries.
    const connection = newRedis(c.redisAddr, c.redisPassword, 0, { commandTimeout: undefined, maxRetriesPerRequest: null });
    worker = new Worker(queueName, (job) => processTask(deps, job.name, job.data), { connection, concurrency: 5 });
    worker.on("error", (err) => console.error("worker:", err.message));
    worker.on("completed", (job) => console.log(`task ${job.name} ${JSON.stringify(job.data)} done`));
    worker.on("failed", (job, err) => {
      if (job && (err instanceof UnrecoverableError || job.attemptsMade >= attempts)) {
        console.error(`task ${job.name} ${JSON.stringify(job.data)} given up after ${job.attemptsMade} attempt(s): ${err.message}`);
      }
    });
    console.log(`worker: consuming queue "${queueName}" (concurrency 5)`);
  }

  // On SIGTERM (container stop) take no new tasks, let running ones finish their writes, then exit.
  // Next.js leaves the signals to us only when NEXT_MANUAL_SIG_HANDLE is set (compose sets it for
  // this service); otherwise its own handler exits at once.
  if (!process.env.NEXT_MANUAL_SIG_HANDLE) {
    console.warn("WARNING: NEXT_MANUAL_SIG_HANDLE is not set; a stop signal exits without waiting for running tasks");
    return;
  }
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`worker: ${signal}, finishing running tasks`);
    await worker?.close().catch((err) => console.error("worker close:", err));
    console.log("worker: stopped");
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
}
