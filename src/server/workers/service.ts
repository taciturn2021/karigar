import type pg from "pg";
import type { IdentityService } from "../identity/service";
import { badRequest, errNotFound } from "../platform/errors";
import { parseMultipart, type Media } from "../platform/media";

// Workers: profiles, onboarding, nearby search. Owns table worker_profiles. Other modules use it
// only through WorkersService.

// The five supported trades (docs/2-TRD.md).
export const trades = ["electrician", "plumber", "ac_technician", "carpenter", "mechanic"];
export const validTrade = (t: string) => trades.includes(t);

// API shapes from docs/2-TRD.md; keys are built in the documented order.
export type WorkerCard = {
  id: number;
  name: string;
  trade: string;
  area: string | null;
  years_exp: number | null;
  team_size: number; // the worker plus helpers; 1 = works alone
  photo_url: string | null;
  intro_audio_url: string | null;
  is_online: boolean;
  available: boolean;
  distance_km: number | null;
  rating_avg: number | null;
  jobs_done: number;
  trust_summary: string | null;
  tags: string[];
  verified: boolean; // identity (CNIC) checked by the team; nothing else about the check is shown
};

export type PriceRange = { low: number; high: number; sample: number };

// RatingParts are the three star ratings of a review (or their averages): quality of the work,
// punctuality and a fair price, each 1 to 5.
export type RatingParts = { quality: number; punctuality: number; price: number };

export type Review = {
  job_id: number;
  rating: number; // overall: the average of the three parts, one decimal
  quality: number;
  punctuality: number;
  price: number;
  body: string | null;
  audio_url: string | null;
  tags: string[];
  created_at: string;
};

export type WorkerDetail = WorkerCard & { rating_parts: RatingParts | null; reviews: Review[]; price_range: PriceRange | null };

// Stats are the review aggregates for one worker.
export type Stats = { ratingAvg: number | null; ratingParts: RatingParts | null; jobsDone: number; tags: string[] };

// The four onboarding questions, in the order they are asked.
export const onboardFields = ["name", "trade", "area", "years_exp"];

// OnboardProfile holds only the fields that were understood; the rest are absent from the JSON.
export type OnboardProfile = { name?: string; trade?: string; skills?: string[]; area?: string; years_exp?: number };

// OnboardAnswer is the AI reading of one spoken answer; nothing is saved.
export type OnboardAnswer = { field: string; profile: OnboardProfile; confidence: number; transcript: string; audio_url: string };

// Extracted is the AI's reading of one answer.
export type Extracted = { profile: OnboardProfile; confidence: number; transcript: string };
export type ExtractFunc = (audioPath: string, field: string) => Promise<Extracted>;

export type LatLng = { lat: number; lng: number };

// ProfileInput is the body of PUT /api/workers/me after JSON decoding (missing values are zero/null).
export type ProfileInput = {
  name: string;
  trade: string;
  skills: string[];
  years_exp: number | null;
  area: string | null;
  lat: number;
  lng: number;
  intro_audio_url: string | null;
  team_size: number | null; // null keeps the stored size (1 for a new profile)
};

// WorkersDeps are injected so this module never imports the other modules (identity only for its type).
export type WorkersDeps = {
  db: pg.Pool;
  media: Media;
  users: Pick<IdentityService, "basics" | "setName">;
  stats: (workerIds: number[]) => Promise<Map<number, Stats>>;
  reviews: (workerId: number) => Promise<Review[] | null>;
  priceRange: (trade: string) => Promise<PriceRange | null>;
  extract: ExtractFunc | null; // null: no AI
  verified: (workerIds: number[]) => Promise<Set<number>>; // which carry the "ID verified" badge
  hidden: () => Promise<number[]>; // users never listed in search: admins
};

const runes = (s: string) => [...s].length;

// validate trims and checks the input in place, with the API's error messages.
function validate(inp: ProfileInput): void {
  inp.name = inp.name.trim();
  if (inp.name === "" || runes(inp.name) > 80) throw badRequest("name is required (max 80 characters)");
  if (!validTrade(inp.trade)) throw badRequest("invalid trade");
  const { lat, lng } = inp;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180 || Number.isNaN(lat) || Number.isNaN(lng)) throw badRequest("invalid location");
  if (inp.years_exp !== null && (inp.years_exp < 0 || inp.years_exp > 80)) throw badRequest("years_exp must be 0 to 80");
  const skills = inp.skills.map((s) => s.trim()).filter((s) => s !== "");
  if (skills.length > 20) throw badRequest("at most 20 skills");
  inp.skills = skills;
  if (inp.area !== null) inp.area = inp.area.trim() || null;
  if (inp.team_size !== null && (inp.team_size < 1 || inp.team_size > 20)) throw badRequest("team_size must be 1 to 20");
}

// ponytail: haversine in SQL; PostGIS index when workers exceed ~100k.
// LEAST(1, ...) guards asin against float rounding just above 1. $1 = lat, $2 = lng.
const haversine = `6371 * 2 * asin(least(1.0, sqrt(power(sin(radians(w.lat - $1::float8)/2),2) + cos(radians($1::float8))*cos(radians(w.lat))*power(sin(radians(w.lng - $2::float8)/2),2))))`;

type CardRow = Omit<WorkerCard, "name" | "rating_avg" | "jobs_done" | "tags" | "verified">;

// trimNil trims s and returns undefined when it is blank or longer than max characters.
function trimNil(s: string | undefined, max: number): string | undefined {
  if (s === undefined || s === null) return undefined;
  const t = s.trim();
  return t === "" || runes(t) > max ? undefined : t;
}

// clamp01 limits an AI confidence to 0..1 (NaN is 0).
export const clamp01 = (n: number) => (Number.isNaN(n) ? 0 : Math.min(1, Math.max(0, n)));

// sanitize makes the AI output safe to send to the client. Pure function.
export function sanitize(field: string, ex: Extracted, audioUrl: string): OnboardAnswer {
  const p = ex.profile;
  const out: OnboardProfile = {};
  const name = trimNil(p.name, 80);
  if (name !== undefined) out.name = name;
  const trade = trimNil(p.trade, 1 << 10);
  if (trade !== undefined && validTrade(trade)) out.trade = trade;
  const seen = new Set<string>();
  const skills: string[] = [];
  for (const raw of p.skills ?? []) {
    const s = raw.trim();
    const k = s.toLowerCase();
    if (s !== "" && !seen.has(k) && skills.length < 20) {
      seen.add(k);
      skills.push(s);
    }
  }
  if (skills.length > 0) out.skills = skills;
  const area = trimNil(p.area, 120);
  if (area !== undefined) out.area = area;
  if (p.years_exp != null && p.years_exp >= 0 && p.years_exp <= 80) out.years_exp = p.years_exp;
  return { field, profile: out, confidence: clamp01(ex.confidence), transcript: ex.transcript.trim(), audio_url: audioUrl };
}

export class WorkersService {
  constructor(private readonly d: WorkersDeps) {}

  // saveProfile creates or updates the worker's profile. is_online and trust_summary are left
  // untouched. On an update, empty skills, a missing location (0,0), a null intro_audio_url and a
  // null team_size keep the stored values.
  async saveProfile(userId: number, inp: ProfileInput): Promise<WorkerCard> {
    validate(inp);
    await this.d.db.query(
      `INSERT INTO worker_profiles (user_id, trade, skills, years_exp, area, lat, lng, intro_audio_url, team_size)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::int, 1))
       ON CONFLICT (user_id) DO UPDATE SET
         trade = EXCLUDED.trade, years_exp = EXCLUDED.years_exp, area = EXCLUDED.area,
         -- An edit that leaves these out keeps what is stored: the profile editor sends only name,
         -- trade, area and years, and must not erase the worker's location, skills or introduction.
         skills = CASE WHEN cardinality(EXCLUDED.skills) = 0 THEN worker_profiles.skills ELSE EXCLUDED.skills END,
         -- A missing location arrives as 0,0, which is open sea, never a worker.
         lat = CASE WHEN EXCLUDED.lat = 0 AND EXCLUDED.lng = 0 THEN worker_profiles.lat ELSE EXCLUDED.lat END,
         lng = CASE WHEN EXCLUDED.lat = 0 AND EXCLUDED.lng = 0 THEN worker_profiles.lng ELSE EXCLUDED.lng END,
         intro_audio_url = COALESCE(EXCLUDED.intro_audio_url, worker_profiles.intro_audio_url),
         team_size = CASE WHEN $9::int IS NULL THEN worker_profiles.team_size ELSE EXCLUDED.team_size END`,
      [userId, inp.trade, inp.skills, inp.years_exp, inp.area, inp.lat, inp.lng, inp.intro_audio_url, inp.team_size],
    );
    await this.d.users.setName(userId, inp.name);
    return this.mustCard(userId);
  }

  // setOnline flips the worker's online switch. No profile is 404 not_found.
  async setOnline(userId: number, online: boolean): Promise<WorkerCard> {
    const { rowCount } = await this.d.db.query("UPDATE worker_profiles SET is_online = $2 WHERE user_id = $1", [userId, online]);
    if (rowCount === 0) throw errNotFound;
    return this.mustCard(userId);
  }

  private async mustCard(userId: number): Promise<WorkerCard> {
    const c = await this.card(userId);
    if (!c) throw errNotFound;
    return c;
  }

  // card returns one worker's card, or null when the user has no profile.
  async card(userId: number, from: LatLng | null = null): Promise<WorkerCard | null> {
    return (await this.cards([userId], from)).get(userId) ?? null;
  }

  // cards returns cards for the given worker ids (ids without a profile are absent).
  async cards(ids: number[], from: LatLng | null = null): Promise<Map<number, WorkerCard>> {
    if (ids.length === 0) return new Map();
    const cards = await this.queryCards("worker_profiles", from, "w.user_id = ANY($3)", [ids], "w.user_id", 0);
    return new Map(cards.map((c) => [c.id, c]));
  }

  // queryCards is the one SQL helper for cards. $1/$2 are lat/lng (NULL without from); extra args start at $3.
  private async queryCards(table: string, from: LatLng | null, where: string, args: unknown[], order: string, limit: number): Promise<WorkerCard[]> {
    // $1/$2 must always be referenced, or Postgres cannot infer their types when from is null.
    const dist = `CASE WHEN $1::float8 IS NULL OR $2::float8 IS NULL THEN NULL ELSE ${haversine} END`;
    let q = `SELECT w.user_id AS id, w.trade, w.area, w.years_exp, w.team_size, w.photo_url, w.intro_audio_url, w.is_online,
      EXISTS (SELECT 1 FROM available_workers a WHERE a.user_id = w.user_id) AS available,
      w.trust_summary, ${dist} AS distance_km
      FROM ${table} w WHERE ${where} ORDER BY ${order}`;
    if (limit > 0) q += ` LIMIT ${limit}`;
    const { rows } = await this.d.db.query<CardRow>(q, [from?.lat ?? null, from?.lng ?? null, ...args]);
    return this.decorate(rows);
  }

  // decorate fills name, photo, review stats and the verified badge for all cards in three batch calls.
  private async decorate(rows: CardRow[]): Promise<WorkerCard[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const basics = await this.d.users.basics(ids);
    const stats = await this.d.stats(ids);
    const verified = await this.d.verified(ids);
    return rows.map((r) => {
      const b = basics.get(r.id);
      const st = stats.get(r.id);
      return {
        id: r.id,
        name: b?.name ?? "",
        trade: r.trade,
        area: r.area,
        years_exp: r.years_exp,
        team_size: r.team_size,
        photo_url: r.photo_url ?? b?.photo_url ?? null,
        intro_audio_url: r.intro_audio_url,
        is_online: r.is_online,
        available: r.available,
        distance_km: r.distance_km,
        rating_avg: st?.ratingAvg ?? null,
        jobs_done: st?.jobsDone ?? 0,
        trust_summary: r.trust_summary,
        tags: st?.tags ?? [],
        verified: verified.has(r.id),
      };
    });
  }

  // search returns available workers (view available_workers only; never cached), nearest first.
  // teamsOnly keeps workers who come with helpers (team_size > 1). Admins are never listed.
  async search(trade: string, from: LatLng | null, radiusKm: number, teamsOnly = false): Promise<WorkerCard[]> {
    if (trade !== "" && !validTrade(trade)) throw badRequest("invalid trade");
    let where = "($3 = '' OR w.trade = $3)";
    if (teamsOnly) where += " AND w.team_size > 1";
    let order = "w.user_id";
    const args: unknown[] = [trade];
    if (from) {
      where += ` AND ${haversine} <= $4`;
      args.push(radiusKm);
      order = `${haversine}, w.user_id`;
    }
    const hidden = await this.d.hidden();
    if (hidden.length > 0) {
      args.push(hidden);
      where += ` AND w.user_id <> ALL($${args.length + 2})`; // args start at $3
    }
    return this.queryCards("available_workers", from, where, args, order, 50);
  }

  // detail returns the card plus the three rating averages, reviews and the trade's price range.
  async detail(id: number, from: LatLng | null): Promise<WorkerDetail> {
    const c = await this.card(id, from);
    if (!c) throw errNotFound;
    const rating_parts = (await this.d.stats([id])).get(id)?.ratingParts ?? null; // cached, like the card's
    const reviews = (await this.d.reviews(id)) ?? [];
    const price_range = await this.d.priceRange(c.trade);
    return { ...c, rating_parts, reviews, price_range };
  }

  // setTrustSummary stores the AI-written trust summary shown on the worker's profile (called from the queue).
  async setTrustSummary(workerId: number, summary: string): Promise<void> {
    const { rowCount } = await this.d.db.query("UPDATE worker_profiles SET trust_summary = NULLIF($2, '') WHERE user_id = $1", [workerId, summary]);
    if (rowCount === 0) throw errNotFound;
  }

  // onboard reads ONE spoken answer and returns what was understood. It saves nothing; the client
  // merges answers. AI failure never blocks the user: the answer comes back empty and the client
  // asks again or shows an icon picker.
  async onboard(userId: number, req: Request): Promise<OnboardAnswer> {
    const form = await parseMultipart(req);
    const f = form.get("field");
    const field = typeof f === "string" ? f : "";
    if (!onboardFields.includes(field)) throw badRequest("field must be name, trade, area or years_exp");
    const url = await this.d.media.save(form, "audio", "audio");
    if (url === "") throw badRequest("audio is required");
    let ex: Extracted = { profile: {}, confidence: 0, transcript: "" };
    if (this.d.extract) {
      const path = this.d.media.path(url);
      try {
        ex = await this.d.extract(path, field);
      } catch (err) {
        console.error(`onboard user ${userId}: extract failed, continuing with empty answer:`, err);
      }
    }
    return sanitize(field, ex, url);
  }
}
