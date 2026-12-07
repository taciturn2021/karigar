import { mustPrincipal, type Ctx, type Handler } from "../platform/api";
import { decodeJSON, json, jsonObject, jsonOpt, pathId } from "../platform/errors";
import { place, type SafetyService } from "./service";

type IdParams = { id?: string };

// POST /api/jobs/{id}/sos {lat?, lng?} (auth and the sos limit). An empty body is fine: an emergency
// request is never refused for its shape. 201 for a new alert, 200 when an open one was raised again.
export const raiseHandler =
  (s: SafetyService): Handler<IdParams> =>
  async (req, ctx) => {
    const id = pathId(ctx.params.id, "id");
    const cl = req.headers.get("content-length");
    const hasBody = (cl !== null && cl !== "0") || req.headers.has("transfer-encoding");
    const b = hasBody ? jsonObject(await decodeJSON(req)) : {};
    const { alert, created } = await s.raise(id, mustPrincipal(ctx as Ctx<unknown>).userId, place(jsonOpt(b.lat, "number"), jsonOpt(b.lng, "number")));
    return json(created ? 201 : 200, alert);
  };

// The admin routes are wrapped with admin: true, so only admins reach these.

// GET /api/admin/sos
export const listHandler =
  (s: SafetyService): Handler<unknown> =>
  async () =>
    json(200, await s.list());

// POST /api/admin/sos/{id}/handle {note?}
export const handleHandler =
  (s: SafetyService): Handler<IdParams> =>
  async (req, ctx) => {
    const b = jsonObject(await decodeJSON(req));
    return json(200, await s.handle(pathId(ctx.params.id, "id"), mustPrincipal(ctx as Ctx<unknown>).userId, jsonOpt(b.note, "string")));
  };
