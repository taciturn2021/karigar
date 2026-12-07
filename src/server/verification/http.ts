import { mustPrincipal, type Ctx, type Handler } from "../platform/api";
import { decodeJSON, errForbidden, json, jsonObject, jsonOpt, pathId } from "../platform/errors";
import type { VerificationService } from "./service";

type IdParams = { id?: string };

// ownOnly lets only workers in (403 forbidden otherwise); they act on their own check only.
function ownOnly(h: (req: Request, workerId: number) => Promise<unknown>): Handler<unknown> {
  return async (req, ctx) => {
    const p = mustPrincipal(ctx as Ctx<unknown>);
    if (p.role !== "worker") throw errForbidden;
    return json(200, await h(req, p.userId));
  };
}

// GET /api/workers/me/verification
export const ownHandler = (s: VerificationService) => ownOnly((_req, uid) => s.own(uid));

// POST /api/workers/me/verification (multipart: cnic, photo). Wrapped with auth and the idCheck limit.
export const submitHandler = (s: VerificationService) => ownOnly((req, uid) => s.submit(uid, req));

// The admin routes are wrapped with admin: true, so only admins reach these.

// GET /api/admin/identity-checks
export const pendingHandler =
  (s: VerificationService): Handler<unknown> =>
  async () =>
    json(200, await s.pending());

// GET /api/admin/identity-checks/{id}
export const adminViewHandler =
  (s: VerificationService): Handler<IdParams> =>
  async (_req, { params }) =>
    json(200, await s.adminView(pathId(params.id, "id")));

// GET /api/admin/identity-checks/{id}/photo
export const photoHandler =
  (s: VerificationService): Handler<IdParams> =>
  async (_req, { params }) =>
    s.photo(pathId(params.id, "id"));

// POST /api/admin/identity-checks/{id}/decision {decision: "verified" | "rejected", reason?}
export const decideHandler =
  (s: VerificationService): Handler<IdParams> =>
  async (req, ctx) => {
    const b = jsonObject(await decodeJSON(req));
    const view = await s.decide(pathId(ctx.params.id, "id"), mustPrincipal(ctx as Ctx<unknown>).userId, jsonOpt(b.decision, "string") ?? "", jsonOpt(b.reason, "string"));
    return json(200, view);
  };
