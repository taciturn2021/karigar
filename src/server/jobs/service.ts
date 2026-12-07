import type { Redis } from "ioredis";
import type pg from "pg";
import type { IdentityService, User } from "../identity/service";
import { withTx } from "../platform/db";
import { badRequest, conflict, errNotFound } from "../platform/errors";
import type { Media } from "../platform/media";
import { allow } from "../platform/ratelimit";
import { validTrade, type PriceRange, type WorkerCard, type WorkersService } from "../workers/service";
import {
  acceptOffer,
  errBadTransition,
  isParty,
  lockJob,
  rejectOffer,
  rowCols,
  setStatus,
  statusCancelled,
  statusConfirmed,
  statusCompleted,
  statusInProgress,
  statusRequested,
  type Row,
} from "./booking";

// Jobs: job requests, chat messages, offers, booking states. Owns tables jobs and messages. Other
// modules use it only through JobsService.

// Job is the API shape from docs/2-TRD.md; keys are built in the documented order.
export type Job = {
  id: number;
  customer: User;
  worker: WorkerCard;
  trade: string;
  description: string;
  urgency: string;
  photo_url: string | null;
  status: string;
  days: number;
  agreed_price: number | null; // the daily rate when days > 1
  total_price: number | null; // agreed_price * days, null until a price is agreed
  start_code: string | null; // only the customer gets it, and only while the job is confirmed
  location: { lat: number; lng: number } | null; // the job address; only while confirmed or in progress
  brief_ur: string | null;
  brief_audio_url: string | null;
  created_at: string;
  completed_at: string | null;
  reviewed: boolean;
};

// Message is a chat message, voice note or price offer inside a job.
export type Message = {
  id: number;
  job_id: number;
  sender_id: number;
  kind: string;
  body: string | null;
  audio_url: string | null;
  body_ur: string | null;
  speech_url: string | null;
  suggested_price: number | null;
  offer_price: number | null;
  offer_status: string | null;
  created_at: string;
};

// CreateInput is the body of POST /api/jobs after JSON decoding (missing values are zero/null).
export type CreateInput = {
  worker_id: number;
  trade: string;
  description: string;
  urgency: string;
  lat: number;
  lng: number;
  photo_url: string | null;
  days: number;
};

// Hook hands an id to background work (the queue). It must not throw.
export type Hook = (id: number) => Promise<void>;

// JobsDeps are injected so this module never imports the other modules' services (only their types).
export type JobsDeps = {
  db: pg.Pool;
  media: Media;
  redis: Redis | null; // price-range cache and start-code attempts; null = no cache, no limit
  users: Pick<IdentityService, "users">;
  workers: Pick<WorkersService, "cards">;
  reviewed: ((jobIds: number[]) => Promise<Set<number>>) | null; // reviews module
  onJobCreated: Hook | null; // queue: job read-aloud
  onVoiceMessage: Hook | null; // queue: transcript + price detection
  onTextMessage: Hook | null; // queue: Urdu text + speech for the worker
};

const msgCols = "id, job_id, sender_id, kind, body, audio_url, body_ur, speech_url, suggested_price, offer_price, offer_status, created_at";

type MessageRow = Omit<Message, "created_at"> & { created_at: Date };

const toMessage = (r: MessageRow): Message => ({ ...r, created_at: r.created_at.toISOString() });

const urgencies = ["now", "today", "flexible"];
const runes = (s: string) => [...s].length;

// validate trims and checks the input in place, with the API's error messages.
function validate(inp: CreateInput): void {
  inp.description = inp.description.trim();
  if (!validTrade(inp.trade)) throw badRequest("invalid trade");
  if (!urgencies.includes(inp.urgency)) throw badRequest("urgency must be now, today or flexible");
  const n = runes(inp.description);
  if (n < 1 || n > 1000) throw badRequest("description is required (max 1000 characters)");
  const { lat, lng } = inp;
  if (Number.isNaN(lat) || Number.isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) throw badRequest("invalid location");
  if (inp.photo_url !== null && !inp.photo_url.startsWith("/media/photo/")) throw badRequest("invalid photo_url");
  if (!Number.isInteger(inp.days) || inp.days < 1 || inp.days > 30) throw badRequest("days must be 1 to 30");
}

const errJobClosed = conflict("job_closed", "this job is closed");
const priceTTLSeconds = 5 * 60;
const round50 = (v: number) => Math.round(v / 50) * 50;
// Wrong start codes: 5 tries per job, refilled over 10 minutes (bucket rl:startcode:<jobId>).
const startCodeLimit = { n: 5, perMs: 10 * 60_000 };

export class JobsService {
  constructor(private readonly d: JobsDeps) {}

  get media(): Media {
    return this.d.media;
  }

  // build assembles Jobs as viewerId sees them, with three batched lookups (users, worker cards,
  // reviewed flags). The start code goes to the job's customer only: the worker must hear it from them.
  // The address goes to both parties once the job is booked (the worker goes there; SOS points to it).
  async build(rows: Row[], viewerId: number): Promise<Job[]> {
    if (rows.length === 0) return [];
    const users = await this.d.users.users(rows.map((r) => r.customer_id));
    const cards = await this.d.workers.cards(rows.map((r) => r.worker_id));
    const reviewed = this.d.reviewed ? await this.d.reviewed(rows.map((r) => r.id)) : new Set<number>();
    return rows.map((r) => ({
      id: r.id,
      customer: users.get(r.customer_id) ?? { id: r.customer_id, email: null, phone: null, role: "" as User["role"], name: null, photo_url: null },
      worker: cards.get(r.worker_id) ?? {
        id: r.worker_id, name: "", trade: "", area: null, years_exp: null, team_size: 1, photo_url: null, intro_audio_url: null, is_online: false,
        available: false, distance_km: null, rating_avg: null, jobs_done: 0, trust_summary: null, tags: [], verified: false,
      },
      trade: r.trade,
      description: r.description,
      urgency: r.urgency,
      photo_url: r.photo_url,
      status: r.status,
      days: r.days,
      agreed_price: r.agreed_price,
      total_price: r.agreed_price === null ? null : r.agreed_price * r.days,
      start_code: viewerId === r.customer_id && r.status === statusConfirmed ? r.start_code : null,
      location: r.status === statusConfirmed || r.status === statusInProgress ? { lat: r.lat, lng: r.lng } : null,
      brief_ur: r.brief_ur,
      brief_audio_url: r.brief_audio_url,
      created_at: r.created_at.toISOString(),
      completed_at: r.completed_at?.toISOString() ?? null,
      reviewed: reviewed.has(r.id),
    }));
  }

  private async buildOne(r: Row, viewerId: number): Promise<Job> {
    return (await this.build([r], viewerId))[0];
  }

  // create books a request to a worker (status requested). The number of days is set here and
  // never changes afterwards: no endpoint updates it.
  async create(customerId: number, inp: CreateInput): Promise<Job> {
    validate(inp);
    if (inp.worker_id === customerId) throw badRequest("you cannot book yourself");
    const card = (await this.d.workers.cards([inp.worker_id])).get(inp.worker_id);
    if (!card) throw errNotFound;
    if (!card.available) throw conflict("worker_busy", "this worker is not available right now");
    const { rows } = await this.d.db.query<Row>(
      `INSERT INTO jobs (customer_id, worker_id, trade, description, urgency, photo_url, lat, lng, days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${rowCols}`,
      [customerId, inp.worker_id, inp.trade, inp.description, inp.urgency, inp.photo_url, inp.lat, inp.lng, inp.days],
    );
    const job = await this.buildOne(rows[0], customerId);
    await this.d.onJobCreated?.(rows[0].id);
    return job;
  }

  private async loadRow(jobId: number): Promise<Row> {
    const { rows } = await this.d.db.query<Row>(`SELECT ${rowCols} FROM jobs WHERE id = $1`, [jobId]);
    if (!rows[0]) throw errNotFound;
    return rows[0];
  }

  // list returns the user's jobs (as customer or worker), newest first.
  async list(userId: number): Promise<Job[]> {
    const { rows } = await this.d.db.query<Row>(
      `SELECT ${rowCols} FROM jobs WHERE customer_id = $1 OR worker_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100`,
      [userId],
    );
    return this.build(rows, userId);
  }

  // get returns a job, its messages and the trade's usual price range (for the offers); non-parties
  // get 404 not_found.
  async get(jobId: number, userId: number): Promise<{ job: Job; messages: Message[]; price_range: PriceRange | null }> {
    const r = await this.loadRow(jobId);
    if (!isParty(r, userId)) throw errNotFound;
    const job = await this.buildOne(r, userId);
    const { rows } = await this.d.db.query<MessageRow>(`SELECT ${msgCols} FROM messages WHERE job_id = $1 ORDER BY id`, [jobId]);
    return { job, messages: rows.map(toMessage), price_range: await this.priceRange(r.trade) };
  }

  // post inserts a message after the party/status checks, in one transaction holding the job lock.
  private post(jobId: number, userId: number, offer: boolean, sql: string, args: unknown[]): Promise<{ msg: Message; row: Row }> {
    return withTx(this.d.db, async (tx) => {
      const row = await lockJob(tx, jobId, userId);
      if (row.status === statusCompleted || row.status === statusCancelled) throw errJobClosed;
      if (offer && row.status !== statusRequested) throw errBadTransition;
      const { rows } = await tx.query<MessageRow>(`${sql} RETURNING ${msgCols}`, args);
      return { msg: toMessage(rows[0]), row };
    });
  }

  // postText sends a chat message.
  async postText(jobId: number, userId: number, body: string): Promise<Message> {
    body = body.trim();
    const n = runes(body);
    if (n < 1 || n > 2000) throw badRequest("body is required (max 2000 characters)");
    const { msg, row } = await this.post(jobId, userId, false, `INSERT INTO messages (job_id, sender_id, kind, body) VALUES ($1, $2, 'text', $3)`, [jobId, userId, body]);
    // The worker is the one who listens, so only the customer's text needs Urdu text + speech.
    if (userId === row.customer_id) await this.d.onTextMessage?.(msg.id);
    return msg;
  }

  // postOffer sends a price offer (pending until the other party answers).
  async postOffer(jobId: number, userId: number, price: number): Promise<Message> {
    if (price < 1 || price > 1_000_000) throw badRequest("offer_price must be between 1 and 1000000");
    const sql = `INSERT INTO messages (job_id, sender_id, kind, offer_price, offer_status) VALUES ($1, $2, 'offer', $3, 'pending')`;
    return (await this.post(jobId, userId, true, sql, [jobId, userId, price])).msg;
  }

  // postVoice sends a voice note; the queue fills in the transcript later.
  async postVoice(jobId: number, userId: number, audioUrl: string): Promise<Message> {
    const sql = `INSERT INTO messages (job_id, sender_id, kind, audio_url) VALUES ($1, $2, 'voice', $3)`;
    const { msg } = await this.post(jobId, userId, false, sql, [jobId, userId, audioUrl]);
    await this.d.onVoiceMessage?.(msg.id);
    return msg;
  }

  // accept confirms the job at the offered price.
  async accept(jobId: number, messageId: number, userId: number): Promise<Job> {
    return this.buildOne(await acceptOffer(this.d.db, jobId, messageId, userId), userId);
  }

  // reject declines a pending offer.
  async reject(jobId: number, messageId: number, userId: number): Promise<Message> {
    await rejectOffer(this.d.db, jobId, messageId, userId);
    return this.messageByID(messageId);
  }

  // setJobStatus moves the job to in_progress (with the start code), completed or cancelled.
  async setJobStatus(jobId: number, userId: number, status: string, code: string | null = null): Promise<Job> {
    const rdb = this.d.redis;
    const attempt = rdb ? async () => (await allow(rdb, "startcode", String(jobId), startCodeLimit)).ok : undefined;
    return this.buildOne(await setStatus(this.d.db, jobId, userId, status, { code, attempt }), userId);
  }

  // forReview returns who is on a job and its status (used by the reviews module).
  async forReview(jobId: number): Promise<{ customerId: number; workerId: number; status: string }> {
    const r = await this.loadRow(jobId);
    return { customerId: r.customer_id, workerId: r.worker_id, status: r.status };
  }

  // jobsDone counts completed jobs per worker.
  async jobsDone(workerIds: number[]): Promise<Map<number, number>> {
    if (workerIds.length === 0) return new Map();
    const { rows } = await this.d.db.query<{ worker_id: number; n: number }>(
      `SELECT worker_id, count(*) AS n FROM jobs WHERE worker_id = ANY($1) AND status = 'completed' GROUP BY worker_id`,
      [workerIds],
    );
    return new Map(rows.map((r) => [r.worker_id, r.n]));
  }

  // priceRange is the typical agreed price for a trade (25th to 75th percentile of completed jobs),
  // or null with fewer than 3 samples. agreed_price is the daily rate on multi-day jobs, so the
  // range is a price for one day of work. Cached in Redis under price:<trade>; Redis errors fall back to the DB.
  // ponytail: price range per trade only; per job-type when there is enough data.
  async priceRange(trade: string): Promise<PriceRange | null> {
    const key = "price:" + trade;
    const rdb = this.d.redis;
    if (rdb) {
      try {
        const raw = await rdb.get(key);
        if (raw !== null) return JSON.parse(raw) as PriceRange | null;
      } catch {
        // a miss: read the database
      }
    }
    const { rows } = await this.d.db.query<{ n: number; lo: number | null; hi: number | null }>(
      `SELECT count(*) AS n,
         percentile_cont(0.25) WITHIN GROUP (ORDER BY agreed_price) AS lo,
         percentile_cont(0.75) WITHIN GROUP (ORDER BY agreed_price) AS hi
       FROM jobs WHERE trade = $1 AND status = 'completed' AND agreed_price IS NOT NULL`,
      [trade],
    );
    const { n, lo, hi } = rows[0];
    const pr = n >= 3 && lo !== null && hi !== null ? { low: round50(lo), high: round50(hi), sample: n } : null;
    if (rdb) {
      await rdb.set(key, JSON.stringify(pr), "EX", priceTTLSeconds).catch((err: Error) => console.error("jobs: cache price range:", err.message));
    }
    return pr;
  }

  // setBrief stores the Urdu brief text and its read-aloud audio for the worker (called from the
  // queue). Either part may be empty (stored as NULL), e.g. text only when Urdu speech is poor.
  async setBrief(jobId: number, briefUr: string, audioUrl: string): Promise<void> {
    const { rowCount } = await this.d.db.query(`UPDATE jobs SET brief_ur = NULLIF($2, ''), brief_audio_url = NULLIF($3, '') WHERE id = $1`, [jobId, briefUr, audioUrl]);
    if (rowCount === 0) throw errNotFound;
  }

  // setMessageSpeech stores the Urdu rewrite of a text message and its audio (called from the queue).
  async setMessageSpeech(messageId: number, bodyUr: string, speechUrl: string): Promise<void> {
    const { rowCount } = await this.d.db.query(
      `UPDATE messages SET body_ur = NULLIF($2, ''), speech_url = NULLIF($3, '') WHERE id = $1 AND kind = 'text'`,
      [messageId, bodyUr, speechUrl],
    );
    if (rowCount === 0) throw errNotFound;
  }

  // setTranscript fills the transcript and detected price of a voice message (called from the queue).
  async setTranscript(messageId: number, body: string, suggestedPrice: number | null): Promise<void> {
    const { rowCount } = await this.d.db.query(`UPDATE messages SET body = $2, suggested_price = $3 WHERE id = $1 AND kind = 'voice'`, [messageId, body, suggestedPrice]);
    if (rowCount === 0) throw errNotFound;
  }

  // rows returns jobs by id without a party check, for modules that check access themselves (safety).
  async rows(ids: number[]): Promise<Map<number, Row>> {
    const { rows } = await this.d.db.query<Row>(`SELECT ${rowCols} FROM jobs WHERE id = ANY($1)`, [ids]);
    return new Map(rows.map((r) => [r.id, r]));
  }

  // jobRow returns a job without a party check. For the queue, never for HTTP handlers.
  jobRow(jobId: number): Promise<Row> {
    return this.loadRow(jobId);
  }

  // messageByID returns a message without a party check. For the queue, never for HTTP handlers.
  async messageByID(messageId: number): Promise<Message> {
    const { rows } = await this.d.db.query<MessageRow>(`SELECT ${msgCols} FROM messages WHERE id = $1`, [messageId]);
    if (!rows[0]) throw errNotFound;
    return toMessage(rows[0]);
  }
}
