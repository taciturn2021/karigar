import type pg from "pg";
import type { EmergencyContact } from "../identity/service";
import { badRequest, conflict, errNotFound } from "../platform/errors";
import type { Row } from "../jobs/booking";

// Safety: SOS alerts raised by a party during a booked job, and the admins' list of them. Owns table
// sos_alerts. An alert changes nothing about the job, and the other party is never told about it.

export type Place = { lat: number; lng: number };
export type Party = { id: number; name: string | null; role: "worker" | "customer"; phone: string | null };

// Alert is one SOS as an admin sees it. location is the position the phone sent, or the job address
// when it sent none.
export type Alert = {
  id: number;
  job: { id: number; trade: string; status: string };
  raised_by: Party;
  other: Party;
  emergency_contact: EmergencyContact | null; // the raiser's, as saved now
  location: Place & { source: "position" | "job" };
  raised_at: string; // the latest raise
  handled_at: string | null;
  handled_by: { id: number; name: string | null } | null;
  note: string | null;
};

type JobInfo = Pick<Row, "id" | "customer_id" | "worker_id" | "trade" | "status" | "lat" | "lng">;

export type SafetyDeps = {
  db: pg.Pool;
  jobs: (ids: number[]) => Promise<Map<number, JobInfo>>; // jobs module, no party check
  users: (ids: number[]) => Promise<Map<number, { name: string | null; phone: string | null }>>; // identity module
  contacts: (ids: number[]) => Promise<Map<number, EmergencyContact>>; // identity module
};

type AlertRow = {
  id: number;
  job_id: number;
  raised_by: number;
  lat: number | null;
  lng: number | null;
  raised_at: Date;
  handled_at: Date | null;
  handled_by: number | null;
  note: string | null;
};

const alertCols = "id, job_id, raised_by, lat, lng, raised_at, handled_at, handled_by, note";
const active = ["confirmed", "in_progress"];
const errNotActive = conflict("job_not_active", "SOS is only for a confirmed or in-progress job");
const errHandled = conflict("already_handled", "this alert has already been handled");

// place checks an optional position: both coordinates or neither, each in range.
export function place(lat: number | null, lng: number | null): Place | null {
  if (lat === null && lng === null) return null;
  if (lat === null || lng === null || !(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180)) throw badRequest("invalid location");
  return { lat, lng };
}

export class SafetyService {
  constructor(private readonly d: SafetyDeps) {}

  // raise records an SOS from a party of a confirmed or in-progress job. While that person's alert on
  // the job is still open, raising again moves its time forward and keeps the newest position sent.
  // Anyone else gets 404, as for the job itself.
  async raise(jobId: number, userId: number, at: Place | null): Promise<{ alert: { id: number; raised_at: string }; created: boolean }> {
    const job = (await this.d.jobs([jobId])).get(jobId);
    if (!job || (job.customer_id !== userId && job.worker_id !== userId)) throw errNotFound;
    if (!active.includes(job.status)) throw errNotActive;
    const { rows } = await this.d.db.query<{ id: number; raised_at: Date; created: boolean }>(
      `INSERT INTO sos_alerts (job_id, raised_by, lat, lng) VALUES ($1, $2, $3, $4)
       ON CONFLICT (job_id, raised_by) WHERE handled_at IS NULL DO UPDATE SET
         raised_at = now(), lat = COALESCE(EXCLUDED.lat, sos_alerts.lat), lng = COALESCE(EXCLUDED.lng, sos_alerts.lng)
       RETURNING id, raised_at, (xmax = 0) AS created`,
      [jobId, userId, at?.lat ?? null, at?.lng ?? null],
    );
    const r = rows[0];
    // Ids only: no phone numbers or coordinates in the log.
    console.info(`sos: alert ${r.id} ${r.created ? "raised" : "raised again"} on job ${jobId} by user ${userId}`);
    return { alert: { id: r.id, raised_at: r.raised_at.toISOString() }, created: r.created };
  }

  // list returns the open alerts, newest first, and the last 20 handled ones.
  async list(): Promise<{ open: Alert[]; handled: Alert[] }> {
    const open = await this.d.db.query<AlertRow>(`SELECT ${alertCols} FROM sos_alerts WHERE handled_at IS NULL ORDER BY raised_at DESC, id DESC LIMIT 100`);
    const handled = await this.d.db.query<AlertRow>(`SELECT ${alertCols} FROM sos_alerts WHERE handled_at IS NOT NULL ORDER BY handled_at DESC, id DESC LIMIT 20`);
    const all = await this.build([...open.rows, ...handled.rows]);
    return { open: all.slice(0, open.rows.length), handled: all.slice(open.rows.length) };
  }

  // handle marks an open alert handled by an admin, with an optional note of up to 500 characters.
  // An alert already handled is 409 already_handled.
  async handle(id: number, adminId: number, note: string | null): Promise<Alert> {
    const text = note?.trim() || null;
    if (text && [...text].length > 500) throw badRequest("note must be at most 500 characters");
    const { rows } = await this.d.db.query<AlertRow>(
      `UPDATE sos_alerts SET handled_at = now(), handled_by = $2, note = $3 WHERE id = $1 AND handled_at IS NULL RETURNING ${alertCols}`,
      [id, adminId, text],
    );
    if (!rows[0]) {
      const { rowCount } = await this.d.db.query("SELECT 1 FROM sos_alerts WHERE id = $1", [id]);
      throw rowCount ? errHandled : errNotFound;
    }
    console.info(`sos: alert ${id} handled by admin ${adminId}`);
    return (await this.build(rows))[0];
  }

  // build fills in the job, both parties, the raiser's emergency contact and who handled it, with
  // one batched lookup each.
  private async build(rows: AlertRow[]): Promise<Alert[]> {
    if (rows.length === 0) return [];
    const jobs = await this.d.jobs([...new Set(rows.map((r) => r.job_id))]);
    const people = new Set<number>();
    for (const r of rows) {
      const j = jobs.get(r.job_id);
      if (j) people.add(j.customer_id).add(j.worker_id);
      if (r.handled_by) people.add(r.handled_by);
    }
    const users = await this.d.users([...people]);
    const contacts = await this.d.contacts([...new Set(rows.map((r) => r.raised_by))]);
    const party = (id: number, role: Party["role"]): Party => ({ id, role, name: users.get(id)?.name ?? null, phone: users.get(id)?.phone ?? null });
    return rows.map((r) => {
      const j = jobs.get(r.job_id)!; // jobs are never deleted
      const byCustomer = r.raised_by === j.customer_id;
      return {
        id: r.id,
        job: { id: j.id, trade: j.trade, status: j.status },
        raised_by: party(r.raised_by, byCustomer ? "customer" : "worker"),
        other: byCustomer ? party(j.worker_id, "worker") : party(j.customer_id, "customer"),
        emergency_contact: contacts.get(r.raised_by) ?? null,
        location: r.lat !== null && r.lng !== null ? { lat: r.lat, lng: r.lng, source: "position" } : { lat: j.lat, lng: j.lng, source: "job" },
        raised_at: r.raised_at.toISOString(),
        handled_at: r.handled_at?.toISOString() ?? null,
        handled_by: r.handled_by ? { id: r.handled_by, name: users.get(r.handled_by)?.name ?? null } : null,
        note: r.note,
      };
    });
  }
}
