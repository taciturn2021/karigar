import type pg from "pg";
import { describe, expect, it } from "vitest";
import { code, mkJob, mkOffer, mkUser, offerStatus, testDb } from "../testutil";
import { acceptOffer, newStartCode, rejectOffer, setStatus, statusCancelled, statusCompleted, statusConfirmed, statusInProgress } from "./booking";

const activeJobs = async (db: pg.Pool, worker: number): Promise<number> =>
  Number((await db.query(`SELECT count(*) FROM jobs WHERE worker_id = $1 AND status IN ('confirmed','in_progress')`, [worker])).rows[0].count);

const freeWorker = (db: pg.Pool, worker: number) => db.query(`UPDATE jobs SET status = 'cancelled' WHERE worker_id = $1 AND status = 'confirmed'`, [worker]);

describe("booking", () => {
  // The mandatory race test: customers accept offers for the same worker at the same moment, each
  // in its own transaction on its own pooled connection. Exactly one booking confirms; the others
  // get 409 worker_busy and their jobs stay requested with the offer still pending.
  it.each([2, 8])("race: %i accepts for the same worker at once (25 rounds)", async (k) => {
    const db = await testDb();
    const worker = await mkUser(db, "worker");
    for (let round = 0; round < 25; round++) {
      const calls = [];
      for (let i = 0; i < k; i++) {
        const c = await mkUser(db, "customer");
        const j = await mkJob(db, c, worker);
        calls.push({ job: j, offer: await mkOffer(db, j, worker, 1500 + i * 100), user: c });
      }
      const codes = await Promise.all(calls.map((a) => code(acceptOffer(db, a.job, a.offer, a.user))));
      const ok = codes.filter((c) => c === "").length;
      const busy = codes.filter((c) => c === "worker_busy").length;
      expect({ round, ok, busy, others: codes.filter((c) => c !== "" && c !== "worker_busy") }).toEqual({ round, ok: 1, busy: k - 1, others: [] });
      expect(await activeJobs(db, worker)).toBe(1);
      // The losers' offers are untouched (still pending) because their transactions rolled back.
      for (const [i, a] of calls.entries()) {
        if (codes[i] !== "") expect(await offerStatus(db, a.offer)).toBe("pending");
      }
      await freeWorker(db, worker);
    }
  });

  it("start codes are 4 digits, leading zeros kept", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const c = newStartCode();
      expect(c).toMatch(/^\d{4}$/);
      seen.add(c);
    }
    expect(seen.size).toBeGreaterThan(1500); // random, not a counter or a constant
    expect([...seen].some((c) => c.startsWith("0"))).toBe(true);
  });

  it("double accept of the same offer", async () => {
    const db = await testDb();
    const worker = await mkUser(db, "worker");
    const cust = await mkUser(db, "customer");
    const job = await mkJob(db, cust, worker);
    const offer = await mkOffer(db, job, worker, 2000);
    const codes = await Promise.all([code(acceptOffer(db, job, offer, cust)), code(acceptOffer(db, job, offer, cust))]);
    expect(codes.sort()).toEqual(["", "offer_not_pending"]);
  });

  it("acceptOffer", async () => {
    const db = await testDb();
    const worker = await mkUser(db, "worker");
    const cust = await mkUser(db, "customer");
    const stranger = await mkUser(db, "customer");
    const job = await mkJob(db, cust, worker);
    const workerOffer = await mkOffer(db, job, worker, 2500);
    const custOffer = await mkOffer(db, job, cust, 2000);

    expect(await code(acceptOffer(db, job, workerOffer, worker))).toBe("own_offer");
    expect(await code(acceptOffer(db, job, workerOffer, stranger))).toBe("not_found");
    expect(await code(acceptOffer(db, job, 999999, cust))).toBe("not_found");
    const j = await acceptOffer(db, job, workerOffer, cust);
    expect(j).toMatchObject({ status: statusConfirmed, agreed_price: 2500 });
    expect(await offerStatus(db, workerOffer)).toBe("accepted");
    expect(await offerStatus(db, custOffer)).toBe("rejected"); // other pending offers are rejected
    // A new offer on a confirmed job cannot be accepted.
    const late = await mkOffer(db, job, worker, 3000);
    expect(await code(acceptOffer(db, job, late, cust))).toBe("offer_not_pending");
  });

  it("rejectOffer", async () => {
    const db = await testDb();
    const worker = await mkUser(db, "worker");
    const cust = await mkUser(db, "customer");
    const job = await mkJob(db, cust, worker);
    const offer = await mkOffer(db, job, worker, 1000);
    expect(await code(rejectOffer(db, job, offer, worker))).toBe("own_offer");
    expect(await code(rejectOffer(db, job, offer, cust))).toBe("");
    expect(await code(rejectOffer(db, job, offer, cust))).toBe("offer_not_pending");
    expect(await code(acceptOffer(db, job, offer, cust))).toBe("offer_not_pending");
  });

  it("setStatus", async () => {
    const db = await testDb();
    const worker = await mkUser(db, "worker");
    const cust = await mkUser(db, "customer");
    const job = await mkJob(db, cust, worker);

    expect(await code(setStatus(db, job, worker, statusInProgress, { code: "1234" }))).toBe("invalid_status"); // start before confirm
    const { start_code } = await acceptOffer(db, job, await mkOffer(db, job, worker, 900), cust);
    expect(start_code).toMatch(/^\d{4}$/);
    expect(await code(setStatus(db, job, cust, statusInProgress, { code: start_code }))).toBe("worker_only");
    expect(await code(setStatus(db, job, worker, statusCompleted))).toBe("invalid_status"); // complete before start
    expect(await code(setStatus(db, job, worker, "bogus"))).toBe("bad_request");
    expect(await code(setStatus(db, job, worker, statusInProgress))).toBe("wrong_code"); // no code
    expect(await code(setStatus(db, job, worker, statusInProgress, { code: start_code === "0000" ? "9999" : "0000" }))).toBe("wrong_code");
    // A refused attempt stops before the code is compared.
    expect(await code(setStatus(db, job, worker, statusInProgress, { code: start_code, attempt: async () => false }))).toBe("too_many_attempts");
    expect((await setStatus(db, job, worker, statusInProgress, { code: start_code })).status).toBe(statusInProgress);
    const j = await setStatus(db, job, worker, statusCompleted);
    expect(j.status).toBe(statusCompleted);
    expect(j.completed_at).toBeInstanceOf(Date);
    expect(await code(setStatus(db, job, cust, statusCancelled))).toBe("invalid_status");

    // The worker is free again: a second job can be confirmed.
    const job2 = await mkJob(db, cust, worker);
    await acceptOffer(db, job2, await mkOffer(db, job2, worker, 700), cust);

    // Customer can cancel; pending offers get rejected; cancelling twice fails.
    const job3 = await mkJob(db, cust, worker);
    const pending = await mkOffer(db, job3, worker, 500);
    expect((await setStatus(db, job3, cust, statusCancelled)).status).toBe(statusCancelled);
    expect(await offerStatus(db, pending)).toBe("rejected");
    expect(await code(setStatus(db, job3, worker, statusCancelled))).toBe("invalid_status");
  });

  // Every path through withTx returns its client to the pool, including errors and the
  // unique-violation path, so a small pool never runs dry.
  it("transactions release their connections on every path", async () => {
    const db = await testDb();
    const worker = await mkUser(db, "worker");
    const cust = await mkUser(db, "customer");
    for (let i = 0; i < 30; i++) {
      const job = await mkJob(db, cust, worker);
      await code(acceptOffer(db, job, 999999, cust)); // not_found inside the transaction
      await code(setStatus(db, job, worker, "bogus"));
    }
    const a = await mkJob(db, cust, worker);
    const b = await mkJob(db, cust, worker);
    await acceptOffer(db, a, await mkOffer(db, a, worker, 100), cust);
    for (let i = 0; i < 30; i++) expect(await code(acceptOffer(db, b, await mkOffer(db, b, worker, 100), cust))).toBe("worker_busy");
    expect(db.totalCount).toBeLessThanOrEqual(10);
    expect(db.idleCount).toBe(db.totalCount);
    expect(db.waitingCount).toBe(0);
  });
});
