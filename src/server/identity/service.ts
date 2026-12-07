import type pg from "pg";
import type { Principal } from "../platform/auth";
import { ApiError, badRequest, errNotFound, errUnauthorized } from "../platform/errors";
import type { Token, Verifier } from "./verifier";

// User is the API shape from docs/2-TRD.md.
export type User = {
  id: number;
  email: string | null;
  phone: string | null;
  role: "worker" | "customer";
  name: string | null;
  photo_url: string | null;
};

// Basic is the public part of a user that other modules show (worker cards, job parties).
export type Basic = { name: string | null; photo_url: string | null };

export const errNoSession = new ApiError(401, "no_session", "call POST /api/auth/session after signing in");

const userCols = "id, email, phone, role, name, photo_url";

// IdentityService maps Firebase accounts to rows in users.
export class IdentityService {
  constructor(
    readonly db: pg.Pool,
    private readonly verifier: Verifier | null,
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
  // that never called session gets 401 no_session.
  async authenticate(idToken: string): Promise<Principal> {
    const t = await this.verify(idToken);
    const { rows } = await this.db.query<{ id: number; role: Principal["role"] }>(
      "SELECT id, role FROM users WHERE firebase_uid = $1",
      [t.uid],
    );
    if (!rows[0]) throw errNoSession;
    return { userId: rows[0].id, role: rows[0].role };
  }

  // session returns the user for idToken, creating it on first sign-in with the given role and the
  // name/photo (Google) or phone number (phone sign-in) from the token. role is ignored for an
  // existing user.
  async session(idToken: string, role: string): Promise<User> {
    const t = await this.verify(idToken);
    const byUid = `SELECT ${userCols} FROM users WHERE firebase_uid = $1`;
    const existing = await this.db.query<User>(byUid, [t.uid]);
    if (existing.rows[0]) return existing.rows[0];
    if (role !== "worker" && role !== "customer") throw badRequest("role must be worker or customer");
    // ON CONFLICT covers two first sign-ins racing (e.g. a double tap); the loser reads the winner's row.
    await this.db.query(
      `INSERT INTO users (firebase_uid, email, phone, role, name, photo_url)
       VALUES ($1, NULLIF($2, ''), NULLIF($3, ''), $4, NULLIF($5, ''), NULLIF($6, ''))
       ON CONFLICT (firebase_uid) DO NOTHING`,
      [t.uid, t.email, t.phone, role, t.name, t.picture],
    );
    const { rows } = await this.db.query<User>(byUid, [t.uid]);
    return rows[0];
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

  // setName sets the user's display name (workers confirm it during onboarding).
  async setName(id: number, name: string): Promise<void> {
    const { rowCount } = await this.db.query("UPDATE users SET name = $2 WHERE id = $1", [id, name]);
    if (rowCount === 0) throw errNotFound;
  }
}
