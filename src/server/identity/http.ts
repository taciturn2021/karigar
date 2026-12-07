import { mustPrincipal, type Handler } from "../platform/api";
import { bearerToken } from "../platform/auth";
import { badRequest, decodeJSON, json, jsonObject, jsonOpt } from "../platform/errors";
import type { IdentityService, User } from "./service";

// WorkerCardFunc returns the caller's WorkerCard, or null if they have no worker profile.
// It is injected (see server/app.ts) so identity does not import workers.
export type WorkerCardFunc = (userId: number) => Promise<unknown>;

// An admin has no worker card, even if they once made a worker profile.
async function me(u: User, workerCard: WorkerCardFunc): Promise<Response> {
  return json(200, { user: u, worker: u.role === "admin" ? null : ((await workerCard(u.id)) ?? null) });
}

// POST /api/auth/session {role}. Runs without auth because the user row may not exist yet.
// An empty body is allowed (an existing user needs no role). A
// request has a body when it declares a non-zero Content-Length or is chunked; Next.js hands
// handlers an empty body stream even when the client sent none.
export function sessionHandler(ids: IdentityService, workerCard: WorkerCardFunc): Handler<unknown> {
  return async (req) => {
    let role = "";
    const cl = req.headers.get("content-length");
    if ((cl !== null && cl !== "0") || req.headers.has("transfer-encoding")) {
      const body = await decodeJSON(req);
      // null is fine; anything else that is not an object is invalid JSON.
      if (body !== null && (typeof body !== "object" || Array.isArray(body))) throw badRequest("invalid JSON body");
      const r = (body as { role?: unknown } | null)?.role;
      if (r !== undefined && r !== null && typeof r !== "string") throw badRequest("invalid JSON body");
      role = r ?? "";
    }
    return me(await ids.session(bearerToken(req), role), workerCard);
  };
}

// GET /api/me (wrapped with auth: true and anyRole: true). The role is the one authenticate decided.
export function meHandler(ids: IdentityService, workerCard: WorkerCardFunc): Handler<unknown> {
  return async (_req, ctx) => {
    const p = mustPrincipal(ctx);
    return me({ ...(await ids.get(p.userId)), role: p.role }, workerCard);
  };
}

// GET, PUT {name, phone} and DELETE /api/me/emergency-contact (auth: true): the caller's own contact only.
export const getContactHandler =
  (ids: IdentityService): Handler<unknown> =>
  async (_req, ctx) =>
    json(200, await ids.emergencyContact(mustPrincipal(ctx).userId));

export const putContactHandler =
  (ids: IdentityService): Handler<unknown> =>
  async (req, ctx) => {
    const b = jsonObject(await decodeJSON(req));
    return json(200, await ids.setEmergencyContact(mustPrincipal(ctx).userId, jsonOpt(b.name, "string") ?? "", jsonOpt(b.phone, "string") ?? ""));
  };

export const deleteContactHandler =
  (ids: IdentityService): Handler<unknown> =>
  async (_req, ctx) => {
    await ids.clearEmergencyContact(mustPrincipal(ctx).userId);
    return json(204, null);
  };
