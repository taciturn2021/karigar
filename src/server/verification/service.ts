import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type pg from "pg";
import { ApiError, conflict, errNotFound } from "../platform/errors";
import { parseMultipart } from "../platform/media";
import { cnicDigits, cnicLookup, decryptCnic, encryptCnic, formatCnic, maskCnic, photoType, type CnicKeys, type PhotoType } from "./cnic";

// Verification: workers' identity checks (CNIC number + one photo of the card front). Owns table
// identity_checks and the PRIVATE_DIR/cnic folder. The number is encrypted at rest and leaves this
// module in full only through adminView.

export type Status = "none" | "pending" | "verified" | "rejected";
export const reasons = ["photo_unclear", "number_mismatch", "not_cnic"] as const;
export type Reason = (typeof reasons)[number];

// OwnCheck is all the worker gets about their own check: no full number, no photo.
export type OwnCheck = {
  available: boolean; // false when CNIC_KEY is missing or malformed: submitting answers 503
  status: Status;
  cnic_masked: string | null; // *****-****567-1
  reason: Reason | null; // only when rejected
  submitted_at: string | null;
  decided_at: string | null;
};

// PendingItem is one row of the admin's waiting list.
export type PendingItem = { worker_id: number; name: string; trade: string; area: string | null; submitted_at: string };

// AdminView is one check as the admin sees it, with the full number.
export type AdminView = PendingItem & {
  status: Exclude<Status, "none">;
  cnic: string | null; // 12345-1234567-1; null for seeded workers, or if it cannot be decrypted with the current key
  has_photo: boolean;
  reason: Reason | null;
  decided_at: string | null;
};

export const maxPhoto = 8 << 20;

const unavailable = new ApiError(503, "verification_unavailable", "identity checks are not available right now");

type Card = { name: string; trade: string; area: string | null };

export type VerificationDeps = {
  db: pg.Pool;
  privateDir: string;
  mediaDir: string;
  keys: () => CnicKeys | null;
  // Name, trade and area for the admin's list, from the workers module (absent: no worker profile).
  cards: (ids: number[]) => Promise<Map<number, Card>>;
};

type Row = {
  worker_id: number;
  status: Exclude<Status, "none">;
  cnic_enc: Buffer | null;
  cnic_last4: string | null;
  photo_file: string | null;
  photo_type: PhotoType | null;
  reason: Reason | null;
  submitted_at: Date | null;
  decided_at: Date | null;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const inside = (child: string, parent: string) => {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  return c === p || c.startsWith(p + path.sep);
};

export class VerificationService {
  constructor(private readonly d: VerificationDeps) {}

  private get folder() {
    return path.join(this.d.privateDir, "cnic");
  }

  // keys returns the CNIC keys, or null when identity checks are off: no usable CNIC_KEY, or a
  // PRIVATE_DIR inside the public media folder.
  private keys(): CnicKeys | null {
    if (inside(this.d.privateDir, this.d.mediaDir)) return null;
    return this.d.keys();
  }

  private async row(workerId: number): Promise<Row | null> {
    const { rows } = await this.d.db.query<Row>(
      `SELECT worker_id, status, cnic_enc, cnic_last4, photo_file, photo_type, reason, submitted_at, decided_at
       FROM identity_checks WHERE worker_id = $1`,
      [workerId],
    );
    return rows[0] ?? null;
  }

  // own is the worker's view of their check.
  async own(workerId: number): Promise<OwnCheck> {
    const r = await this.row(workerId);
    return {
      available: this.keys() !== null,
      status: r?.status ?? "none",
      cnic_masked: r?.cnic_last4 ? maskCnic(r.cnic_last4) : null,
      reason: r?.reason ?? null,
      submitted_at: iso(r?.submitted_at ?? null),
      decided_at: iso(r?.decided_at ?? null),
    };
  }

  // submit stores a worker's CNIC number and card photo (multipart: cnic, photo) for checking. Allowed
  // with no check yet or after "not accepted"; a resubmission replaces the old photo file.
  async submit(workerId: number, req: Request): Promise<OwnCheck> {
    const keys = this.keys();
    if (!keys) throw unavailable;
    if ((await this.d.cards([workerId])).size === 0) throw errNotFound; // no worker profile
    const form = await parseMultipart(req);
    const typed = form.get("cnic");
    const digits = typeof typed === "string" ? cnicDigits(typed) : null;
    if (!digits) throw new ApiError(400, "invalid_cnic", "the CNIC number must be 13 digits");
    const f = form.get("photo");
    if (!(f instanceof File) || f.size === 0) throw new ApiError(400, "invalid_photo", "a photo of the card is required");
    if (f.size > maxPhoto) throw new ApiError(400, "photo_too_large", "the photo must be at most 8 MB");
    const bytes = new Uint8Array(await f.arrayBuffer());
    const type = photoType(bytes);
    if (!type) throw new ApiError(400, "invalid_photo", "the photo must be a JPEG, PNG or WebP image");

    // The file name is random: it says nothing about the worker or the number.
    const file = randomBytes(16).toString("hex");
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    await writeFile(path.join(this.folder, file), bytes, { mode: 0o600 });
    let old: string | null = null;
    try {
      // The old file name is read in the same statement; only a missing or "not accepted" check is replaced.
      const { rows } = await this.d.db.query<{ old_file: string | null }>(
        `WITH old AS (SELECT photo_file FROM identity_checks WHERE worker_id = $1)
         INSERT INTO identity_checks (worker_id, status, cnic_enc, cnic_lookup, cnic_last4, photo_file, photo_type, submitted_at)
         VALUES ($1, 'pending', $2, $3, $4, $5, $6, now())
         ON CONFLICT (worker_id) DO UPDATE SET
           status = 'pending', cnic_enc = EXCLUDED.cnic_enc, cnic_lookup = EXCLUDED.cnic_lookup,
           cnic_last4 = EXCLUDED.cnic_last4, photo_file = EXCLUDED.photo_file, photo_type = EXCLUDED.photo_type,
           reason = NULL, submitted_at = now(), decided_at = NULL, decided_by = NULL
         WHERE identity_checks.status = 'rejected'
         RETURNING (SELECT photo_file FROM old) AS old_file`,
        [workerId, encryptCnic(keys, digits), cnicLookup(keys, digits), digits.slice(-4), file, type],
      );
      if (!rows[0]) {
        const status = (await this.row(workerId))?.status;
        throw status === "verified" ? conflict("already_verified", "your identity is already verified") : conflict("already_submitted", "your card is already waiting to be checked");
      }
      old = rows[0].old_file;
    } catch (err) {
      await rm(path.join(this.folder, file), { force: true });
      // The unique index on cnic_lookup: another worker has this number. Whose is never said.
      if ((err as { code?: string }).code === "23505") throw conflict("cnic_taken", "this CNIC number is already used by another account");
      throw err;
    }
    if (old) await rm(path.join(this.folder, old), { force: true }).catch(() => {});
    console.info(`identity check: worker ${workerId} submitted a card`);
    return this.own(workerId);
  }

  // pending lists the checks waiting for an admin, oldest first.
  async pending(): Promise<PendingItem[]> {
    const { rows } = await this.d.db.query<{ worker_id: number; submitted_at: Date }>(
      "SELECT worker_id, submitted_at FROM identity_checks WHERE status = 'pending' ORDER BY submitted_at, worker_id",
    );
    const cards = await this.d.cards(rows.map((r) => r.worker_id));
    return rows.map((r) => {
      const c = cards.get(r.worker_id);
      return { worker_id: r.worker_id, name: c?.name ?? "", trade: c?.trade ?? "", area: c?.area ?? null, submitted_at: r.submitted_at.toISOString() };
    });
  }

  // adminView is one check with the full number, for an admin only. No check is 404.
  async adminView(workerId: number): Promise<AdminView> {
    const r = await this.row(workerId);
    if (!r) throw errNotFound;
    const c = (await this.d.cards([workerId])).get(workerId);
    let cnic: string | null = null;
    const keys = this.d.keys();
    if (r.cnic_enc && keys) {
      try {
        cnic = formatCnic(decryptCnic(keys, r.cnic_enc));
      } catch {
        console.error(`identity check: worker ${workerId}: the stored number cannot be decrypted with the current CNIC_KEY`);
      }
    }
    return {
      worker_id: workerId,
      name: c?.name ?? "",
      trade: c?.trade ?? "",
      area: c?.area ?? null,
      submitted_at: iso(r.submitted_at) ?? "",
      status: r.status,
      cnic,
      has_photo: r.photo_file !== null,
      reason: r.reason,
      decided_at: iso(r.decided_at),
    };
  }

  // photo answers with the card photo: the stored, content-checked type, never cached, never sniffed.
  async photo(workerId: number): Promise<Response> {
    const r = await this.row(workerId);
    if (!r?.photo_file || !r.photo_type) throw errNotFound;
    const file = path.join(this.folder, r.photo_file);
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) throw errNotFound;
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, {
      headers: {
        "Content-Type": r.photo_type,
        "Content-Length": String(st.size),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
      },
    });
  }

  // decide marks a waiting check verified, or not accepted with one of the preset reasons. Only a
  // waiting check can be decided (409 not_pending). Not accepted frees the number for the next try.
  async decide(workerId: number, adminId: number, decision: string, reason: string | null): Promise<AdminView> {
    if (decision !== "verified" && decision !== "rejected") throw new ApiError(400, "bad_request", "decision must be verified or rejected");
    if (decision === "rejected" && !reasons.includes(reason as Reason)) throw new ApiError(400, "bad_request", `reason must be one of ${reasons.join(", ")}`);
    const { rowCount } = await this.d.db.query(
      `UPDATE identity_checks SET status = $2, reason = $3, decided_at = now(), decided_by = $4,
         cnic_lookup = CASE WHEN $2 = 'rejected' THEN NULL ELSE cnic_lookup END
       WHERE worker_id = $1 AND status = 'pending'`,
      [workerId, decision, decision === "rejected" ? reason : null, adminId],
    );
    if (rowCount === 0) {
      if (!(await this.row(workerId))) throw errNotFound;
      throw conflict("not_pending", "this check has already been decided");
    }
    console.info(`identity check: worker ${workerId} ${decision}${decision === "rejected" ? ` (${reason})` : ""} by admin ${adminId}`);
    return this.adminView(workerId);
  }

  // verified returns which of the given workers carry the "ID verified" badge.
  async verified(ids: number[]): Promise<Set<number>> {
    if (ids.length === 0) return new Set();
    const { rows } = await this.d.db.query<{ worker_id: number }>(
      "SELECT worker_id FROM identity_checks WHERE worker_id = ANY($1) AND status = 'verified'",
      [ids],
    );
    return new Set(rows.map((r) => r.worker_id));
  }
}
