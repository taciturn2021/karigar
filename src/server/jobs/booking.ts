import { randomInt } from "node:crypto";
import type pg from "pg";
import { withTx } from "../platform/db";
import { ApiError, badRequest, conflict, errNotFound } from "../platform/errors";

// Booking state machine. The guarantee that a worker holds at most one active job lives in the
// database (unique index one_active_job_per_worker), not here: two accepts racing for the same
// worker both reach the UPDATE, and Postgres lets exactly one commit.

export const statusRequested = "requested";
export const statusConfirmed = "confirmed";
export const statusInProgress = "in_progress";
export const statusCompleted = "completed";
export const statusCancelled = "cancelled";

// Row is a jobs row as stored.
export type Row = {
  id: number;
  customer_id: number;
  worker_id: number;
  trade: string;
  description: string;
  urgency: string;
  photo_url: string | null;
  lat: number;
  lng: number;
  status: string;
  days: number;
  agreed_price: number | null; // per day when days > 1
  start_code: string | null;
  brief_ur: string | null;
  brief_audio_url: string | null;
  created_at: Date;
  completed_at: Date | null;
};

export const rowCols = `id, customer_id, worker_id, trade, description, urgency, photo_url, lat, lng,
  status, days, agreed_price, start_code, brief_ur, brief_audio_url, created_at, completed_at`;

// isParty reports whether userId is the job's customer or worker.
export const isParty = (j: Row, userId: number) => userId === j.customer_id || userId === j.worker_id;

const errWorkerBusy = conflict("worker_busy", "this worker is already on another job");
const errOfferNotPending = conflict("offer_not_pending", "this offer was already answered");
export const errBadTransition = conflict("invalid_status", "the job cannot move to that status now");
export const errWrongCode = new ApiError(400, "wrong_code", "the start code is wrong");
export const errTooManyAttempts = new ApiError(429, "too_many_attempts", "too many wrong codes, try again in a few minutes");

// newStartCode is the 4-digit code the customer tells the worker on arrival (leading zeros allowed).
export const newStartCode = () => String(randomInt(10_000)).padStart(4, "0");

type Db = Pick<pg.Pool | pg.PoolClient, "query">;

// lockJob loads a job FOR UPDATE inside tx and checks userId is a party.
export async function lockJob(tx: Db, jobId: number, userId: number): Promise<Row> {
  const { rows } = await tx.query<Row>(`SELECT ${rowCols} FROM jobs WHERE id = $1 FOR UPDATE`, [jobId]);
  const j = rows[0];
  if (!j || !isParty(j, userId)) throw errNotFound; // don't reveal other people's jobs
  return j;
}

type Offer = { sender_id: number; offer_price: number | null; offer_status: string | null };

async function loadOffer(tx: Db, jobId: number, messageId: number): Promise<Offer> {
  const { rows } = await tx.query<Offer>(
    `SELECT sender_id, offer_price, offer_status FROM messages WHERE id = $1 AND job_id = $2 AND kind = 'offer'`,
    [messageId, jobId],
  );
  if (!rows[0]) throw errNotFound;
  return rows[0];
}

// acceptOffer confirms the job at the offered price. Only the party who did not send the offer
// may accept, only while the job is requested and the offer pending. Other pending offers on the
// job are rejected. Confirming creates the job's start code. If the worker already holds an active job, nothing changes and the caller
// gets 409 worker_busy.
export function acceptOffer(db: pg.Pool, jobId: number, messageId: number, userId: number): Promise<Row> {
  return withTx(db, async (tx) => {
    const j = await lockJob(tx, jobId, userId);
    const o = await loadOffer(tx, jobId, messageId);
    if (o.sender_id === userId) throw new ApiError(403, "own_offer", "the other person must accept your offer");
    if (o.offer_status !== "pending" || j.status !== statusRequested) throw errOfferNotPending;

    // The unique partial index rejects this when the worker already has a confirmed/in_progress job.
    let out: Row;
    try {
      const { rows } = await tx.query<Row>(
        `UPDATE jobs SET status = 'confirmed', agreed_price = $2, start_code = $3 WHERE id = $1 RETURNING ${rowCols}`,
        [jobId, o.offer_price, newStartCode()],
      );
      out = rows[0];
    } catch (err) {
      const e = err as { code?: string; constraint?: string };
      if (e.code === "23505" && e.constraint === "one_active_job_per_worker") throw errWorkerBusy;
      throw err;
    }
    await tx.query(`UPDATE messages SET offer_status = 'accepted' WHERE id = $1`, [messageId]);
    await tx.query(`UPDATE messages SET offer_status = 'rejected' WHERE job_id = $1 AND kind = 'offer' AND offer_status = 'pending'`, [jobId]);
    return out;
  });
}

// rejectOffer marks a pending offer rejected. Only the party who did not send it may reject.
export function rejectOffer(db: pg.Pool, jobId: number, messageId: number, userId: number): Promise<void> {
  return withTx(db, async (tx) => {
    await lockJob(tx, jobId, userId);
    const o = await loadOffer(tx, jobId, messageId);
    if (o.sender_id === userId) throw new ApiError(403, "own_offer", "you cannot reject your own offer");
    if (o.offer_status !== "pending") throw errOfferNotPending;
    await tx.query(`UPDATE messages SET offer_status = 'rejected' WHERE id = $1`, [messageId]);
  });
}

// StartCheck is what starting a job needs: the code the worker typed, and attempt, which counts
// one try and returns false once the job has had too many (no attempt = no limit).
export type StartCheck = { code: string | null; attempt?: () => Promise<boolean> };

// setStatus moves a job along confirmed -> in_progress -> completed (worker only), or to cancelled
// (either party, from any state before completed). Starting needs the job's start code.
export function setStatus(db: pg.Pool, jobId: number, userId: number, to: string, start: StartCheck = { code: null }): Promise<Row> {
  return withTx(db, async (tx) => {
    const j = await lockJob(tx, jobId, userId);
    if (to === statusInProgress || to === statusCompleted) {
      if (userId !== j.worker_id) throw new ApiError(403, "worker_only", "only the worker can update progress");
      const from = to === statusCompleted ? statusInProgress : statusConfirmed;
      if (j.status !== from) throw errBadTransition;
      if (to === statusInProgress) {
        // The try is counted before the code is compared, so a correct guess after the limit is refused too.
        if (start.attempt && !(await start.attempt())) throw errTooManyAttempts;
        if (j.start_code === null || start.code !== j.start_code) throw errWrongCode;
      }
    } else if (to === statusCancelled) {
      if (j.status === statusCompleted || j.status === statusCancelled) throw errBadTransition;
    } else {
      throw badRequest("status must be in_progress, completed or cancelled");
    }
    const { rows } = await tx.query<Row>(
      `UPDATE jobs SET status = $2,
         completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE completed_at END
       WHERE id = $1 RETURNING ${rowCols}`,
      [jobId, to],
    );
    if (to === statusCancelled) {
      await tx.query(`UPDATE messages SET offer_status = 'rejected' WHERE job_id = $1 AND kind = 'offer' AND offer_status = 'pending'`, [jobId]);
    }
    return rows[0];
  });
}
