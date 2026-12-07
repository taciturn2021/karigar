// The queue client against the real test Redis. Ported from the Go queue_test.go.
import { describe, expect, it } from "vitest";
import { testRedis } from "../testutil";
import { TaskQueue, taskTypes } from "./queue";
import { newRedis } from "./redis";

describe("queue", () => {
  it("enqueue", async () => {
    const rdb = await testRedis();
    const q = new TaskQueue(rdb);
    try {
      await q.transcribe(11);
      await q.speech(44);
      await q.jobBrief(22);
      await q.reviewAnalyze(33);
      // A duplicate for the same object is accepted silently and not queued twice.
      await q.transcribe(11);

      const jobs = await q.queue.getWaiting();
      const got: Record<string, string> = {};
      for (const j of jobs) {
        got[j.name] = JSON.stringify(j.data);
        expect(j.opts.attempts, `${j.name} attempts`).toBe(4);
      }
      expect(jobs, JSON.stringify(got)).toHaveLength(4);
      expect(got).toEqual({
        [taskTypes.transcribe]: `{"message_id":11}`,
        [taskTypes.speech]: `{"message_id":44}`,
        [taskTypes.jobBrief]: `{"job_id":22}`,
        [taskTypes.reviewAnalyze]: `{"job_id":33}`,
      });
    } finally {
      await q.close();
    }
  });

  it("enqueue gives up instead of hanging while Redis is down", async () => {
    const down = newRedis("127.0.0.1:1"); // nothing listens on port 1
    const q = new TaskQueue(down);
    const start = Date.now();
    await expect(q.jobBrief(1)).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(3000);
    await q.close().catch(() => {});
    down.disconnect();
  });
});
