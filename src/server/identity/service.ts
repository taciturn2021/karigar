import type pg from "pg";
import type { Principal } from "../platform/auth";
import { ApiError, badRequest, errNotFound, errUnauthorized } from "../platform/errors";
import type { Token, Verifier } from "./verifier";

// User is the API shape from docs/2-TRD.md. role is "admin" for someone the ADMINS setting lists,
// whatever they picked at sign-up (the stored role stays worker or customer).
export type User = {
  id: number;
  email: string | null;
  phone: string | null;
  role: Principal["role"];
  name: string | null;
  photo_url: string | null;
};

// Basic is the public part of a user that other modules show (worker cards, job parties).
export type Basic = { name: string | null; photo_url: string | null };

export const errNoSession = new ApiError(401, "no_session", "call POST /api/auth/session after signing in");

// EmergencyContact is the one person a user wants told in an emergency. It goes only to the user
// themself and to admins looking at an SOS alert, never into User (which the other party of a job sees).
export type EmergencyContact = { name: string; phone: string };

export const errInvalidPhone = new ApiError(400, "invalid_phone", "the phone number must be a Pakistani mobile or landline number");

// normalisePhone reads a Pakistani number as people write it (03001234567, +92 300 1234567,
// 0092-300-1234567, 051-1234567) and returns it as +92 followed by the national number, or null.
// Mobile numbers are 3 and nine more digits; landlines are an area code and number, 8 to 10 digits.
export function normalisePhone(raw: string): string | null {
  const m = /^(?:\+92|0092|92|0)([1-9]\d{7,9})$/.exec(raw.replace(/[\s().-]/g, ""));
  if (!m) return null;
  if (m[1].startsWith("3") && m[1].length !== 10) return null;
  return "+92" + m[1];
}

const userCols = "id, email, phone, role, name, photo_url";

// AdminRule is the part of the settings that says who is an admin (config() fits it).
export type AdminRule = { admins: string[]; authDev: boolean };

// adminList splits the ADMINS entries into phone numbers, lower-case emails and dev tokens. Spaces are
// ignored. Dev tokens count only with AUTH_DEV=1.
function adminList({ admins, authDev }: AdminRule) {
  const phones: string[] = [];
  const emails: string[] = [];
  const devTokens: string[] = [];
  for (const raw of admins) {
    const e = raw.replace(/\s/g, "");
    if (e.startsWith("dev:")) {
      if (authDev && e.length > 4) devTokens.push(e);
    } else if (e.includes("@")) emails.push(e.toLowerCase());
    else if (e !== "") phones.push(e);
  }
  return { phones, emails, devTokens };
}

// isAdmin says whether a verified token belongs to someone ADMINS lists: by its phone number, its
// confirmed email (case-insensitive), or, with AUTH_DEV=1, the dev token itself ("dev:admin-e2e").
// An unconfirmed email never counts: anyone can open an email/password account under any address.
export function isAdmin(rule: AdminRule, t: Token, idToken: string): boolean {
  const { phones, emails, devTokens } = adminList(rule);
  const phone = t.phone.replace(/\s/g, "");
  const email = t.email.trim().toLowerCase();
  return (phone !== "" && phones.includes(phone)) || (t.emailVerified && email !== "" && emails.includes(email)) || devTokens.includes(idToken);
}

// IdentityService maps Firebase accounts to rows in users.
export class IdentityService {
  constructor(
    readonly db: pg.Pool,
    private readonly verifier: Verifier | null,
    // Read on every call, so a change to ADMINS takes effect at the person's next request.
    private readonly adminRule: () => AdminRule = () => ({ admins: [], authDev: false }),
  ) {}

  // verify returns the token's claims; a missing or bad token is 401 unauthorized.
  private async verify(idToken: string): Promise<Token> {
    if (!idToken) throw errUnauthorized;
    // No verifier configured: refuse to authenticate anything (the server should not have started).
    if (!this.verifier) throw new Error("no token verifier: set FIREBASE_PROJECT_ID (or AUTH_DEV=1)");
    let t: Token;
    try {
      t = await this.verifier(idToken);
    } catch {
      throw errUnauthorized;
    }
    if (!t.uid) throw errUnauthorized;
    return t;
  }

  // authenticate resolves an ID token to the user's id and role. A valid token for an account
  // that never called session gets 401 no_session. The admin role is decided here on every request
  // from the token and the ADMINS setting, never from the stored role.
  async authenticate(idToken: string): Promise<Principal> {
    const t = await this.verify(idToken);
    const { rows } = await this.db.query<{ id: number; role: Principal["role"] }>(
      "SELECT id, role FROM users WHERE firebase_uid = $1",
      [t.uid],
    );
    if (!rows[0]) throw errNoSession;
    return { userId: rows[0].id, role: isAdmin(this.adminRule(), t, idToken) ? "admin" : rows[0].role };
  }

  // adminIds returns the ids of the existing users ADMINS lists, so worker search can leave them out.
  async adminIds(): Promise<number[]> {
    const { phones, emails, devTokens } = adminList(this.adminRule());
    if (phones.length + emails.length + devTokens.length === 0) return [];
    // A dev token "dev:<uid>" signs in the user whose firebase_uid is <uid> (see devVerifier).
    const { rows } = await this.db.query<{ id: number }>(
      "SELECT id FROM users WHERE phone = ANY($1) OR lower(email) = ANY($2) OR firebase_uid = ANY($3)",
      [phones, emails, devTokens.map((d) => d.slice(4))],
    );
    return rows.map((r) => r.id);
  }

  // session returns the user for idToken, creating it on first sign-in with the given role and the
  // name/photo (Google) or phone number (phone sign-in) from the token. role is ignored for an
  // existing user, except that nobody can ask for "admin". Someone ADMINS lists comes back as admin.
  async session(idToken: string, role: string): Promise<User> {
    if (role === "admin") throw badRequest("role must be worker or customer");
    const t = await this.verify(idToken);
    const asAdmin = (u: User): User => (isAdmin(this.adminRule(), t, idToken) ? { ...u, role: "admin" } : u);
    const byUid = `SELECT ${userCols} FROM users WHERE firebase_uid = $1`;
    const existing = await this.db.query<User>(byUid, [t.uid]);
    if (existing.rows[0]) return asAdmin(existing.rows[0]);
    if (role !== "worker" && role !== "customer") throw badRequest("role must be worker or customer");
    // ON CONFLICT covers two first sign-ins racing (e.g. a double tap); the loser reads the winner's row.
    await this.db.query(
      `INSERT INTO users (firebase_uid, email, phone, role, name, photo_url)
       VALUES ($1, NULLIF($2, ''), NULLIF($3, ''), $4, NULLIF($5, ''), NULLIF($6, ''))
       ON CONFLICT (firebase_uid) DO NOTHING`,
      [t.uid, t.email, t.phone, role, t.name, t.picture],
    );
    const { rows } = await this.db.query<User>(byUid, [t.uid]);
    return asAdmin(rows[0]);
  }

  // get returns a user by id, or 404 not_found.
  async get(id: number): Promise<User> {
    const { rows } = await this.db.query<User>(`SELECT ${userCols} FROM users WHERE id = $1`, [id]);
    if (!rows[0]) throw errNotFound;
    return rows[0];
  }

  // basics returns name and photo for each id that exists.
  async basics(ids: number[]): Promise<Map<number, Basic>> {
    const { rows } = await this.db.query<Basic & { id: number }>(
      "SELECT id, name, photo_url FROM users WHERE id = ANY($1)",
      [ids],
    );
    return new Map(rows.map((r) => [r.id, { name: r.name, photo_url: r.photo_url }]));
  }

  // users returns full users by id (ids that don't exist are absent).
  async users(ids: number[]): Promise<Map<number, User>> {
    const { rows } = await this.db.query<User>(`SELECT ${userCols} FROM users WHERE id = ANY($1)`, [ids]);
    return new Map(rows.map((u) => [u.id, u]));
  }

  // emergencyContacts returns the saved contact of each id that has one.
  async emergencyContacts(ids: number[]): Promise<Map<number, EmergencyContact>> {
    const { rows } = await this.db.query<EmergencyContact & { id: number }>(
      "SELECT id, emergency_name AS name, emergency_phone AS phone FROM users WHERE id = ANY($1) AND emergency_phone IS NOT NULL",
      [ids],
    );
    return new Map(rows.map((r) => [r.id, { name: r.name, phone: r.phone }]));
  }

  // emergencyContact returns the user's own contact, or null when none is saved.
  async emergencyContact(id: number): Promise<EmergencyContact | null> {
    return (await this.emergencyContacts([id])).get(id) ?? null;
  }

  // setEmergencyContact saves (or replaces) the user's contact: a name of 1 to 60 characters and a
  // Pakistani phone number, stored in +92 form.
  async setEmergencyContact(id: number, name: string, phone: string): Promise<EmergencyContact> {
    name = name.trim();
    const n = [...name].length;
    if (n < 1 || n > 60) throw badRequest("name is required (max 60 characters)");
    const normal = normalisePhone(phone);
    if (!normal) throw errInvalidPhone;
    const { rowCount } = await this.db.query("UPDATE users SET emergency_name = $2, emergency_phone = $3 WHERE id = $1", [id, name, normal]);
    if (rowCount === 0) throw errNotFound;
    return { name, phone: normal };
  }

  // clearEmergencyContact removes the user's contact (nothing happens if none is saved).
  async clearEmergencyContact(id: number): Promise<void> {
    await this.db.query("UPDATE users SET emergency_name = NULL, emergency_phone = NULL WHERE id = $1", [id]);
  }

  // setName sets the user's display name (workers confirm it during onboarding).
  async setName(id: number, name: string): Promise<void> {
    const { rowCount } = await this.db.query("UPDATE users SET name = $2 WHERE id = $1", [id, name]);
    if (rowCount === 0) throw errNotFound;
  }
}
