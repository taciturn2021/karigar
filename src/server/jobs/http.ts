import { mustPrincipal, type Ctx, type Handler } from "../platform/api";
import type { Principal } from "../platform/auth";
import { badRequest, decodeJSON, errForbidden, json, jsonInt, jsonObject, jsonOpt, pathId } from "../platform/errors";
import { parseMultipart } from "../platform/media";
import { validTrade } from "../workers/service";
import type { CreateInput, JobsService } from "./service";

type JobParams = { id?: string };
type OfferParams = { id?: string; message_id?: string };

// handle resolves the principal and answers status with fn's result. Every jobs route uses auth: true.
function handle<P>(status: number, fn: (req: Request, p: Principal, params: P) => Promise<unknown>): Handler<P> {
  return async (req, ctx) => json(status, await fn(req, mustPrincipal(ctx as Ctx<unknown>), ctx.params));
}

export function createInput(body: unknown): CreateInput {
  const b = jsonObject(body);
  return {
    worker_id: jsonInt(b.worker_id) ?? 0,
    trade: jsonOpt(b.trade, "string") ?? "",
    description: jsonOpt(b.description, "string") ?? "",
    urgency: jsonOpt(b.urgency, "string") ?? "",
    lat: jsonOpt(b.lat, "number") ?? 0,
    lng: jsonOpt(b.lng, "number") ?? 0,
    photo_url: jsonOpt(b.photo_url, "string"),
    days: jsonInt(b.days) ?? 1,
  };
}

// POST /api/jobs (customers only)
export const createHandler = (s: JobsService) =>
  handle<unknown>(201, async (req, p) => {
    if (p.role !== "customer") throw errForbidden;
    return s.create(p.userId, createInput(await decodeJSON(req)));
  });

// GET /api/jobs
export const listHandler = (s: JobsService) => handle<unknown>(200, (_req, p) => s.list(p.userId));

// GET /api/jobs/{id}
export const getHandler = (s: JobsService) => handle<JobParams>(200, (_req, p, params) => s.get(pathId(params.id, "id"), p.userId));

// POST /api/jobs/{id}/messages: JSON {kind: "text", body} or {kind: "offer", offer_price}, or a
// multipart voice note in field "audio".
export const postMessageHandler = (s: JobsService) =>
  handle<JobParams>(201, async (req, p, params) => {
    const id = pathId(params.id, "id");
    if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
      const url = await s.media.save(await parseMultipart(req), "audio", "audio");
      if (url === "") throw badRequest("audio is required");
      return s.postVoice(id, p.userId, url);
    }
    const b = jsonObject(await decodeJSON(req));
    const kind = jsonOpt(b.kind, "string") ?? "";
    const body = jsonOpt(b.body, "string") ?? "";
    const price = jsonInt(b.offer_price);
    if (kind === "text") return s.postText(id, p.userId, body);
    if (kind === "offer") {
      if (price === null) throw badRequest("offer_price is required");
      return s.postOffer(id, p.userId, price);
    }
    throw badRequest("kind must be text or offer (send voice as multipart)");
  });

// POST /api/jobs/{id}/offers/{message_id}/accept
export const acceptHandler = (s: JobsService) =>
  handle<OfferParams>(200, (_req, p, params) => s.accept(pathId(params.id, "id"), pathId(params.message_id, "message_id"), p.userId));

// POST /api/jobs/{id}/offers/{message_id}/reject
export const rejectHandler = (s: JobsService) =>
  handle<OfferParams>(200, (_req, p, params) => s.reject(pathId(params.id, "id"), pathId(params.message_id, "message_id"), p.userId));

// POST /api/jobs/{id}/status {status, code}: code is the start code, needed for in_progress
export const statusHandler = (s: JobsService) =>
  handle<JobParams>(200, async (req, p, params) => {
    const id = pathId(params.id, "id");
    const b = jsonObject(await decodeJSON(req));
    return s.setJobStatus(id, p.userId, jsonOpt(b.status, "string") ?? "", jsonOpt(b.code, "string"));
  });

// GET /api/price-range?trade=: the trade's usual price range (or null), for a trade the customer
// picked by hand rather than one the AI read from their description.
export const priceRangeHandler = (s: JobsService) =>
  handle<unknown>(200, async (req) => {
    const trade = new URL(req.url).searchParams.get("trade") ?? "";
    if (!validTrade(trade)) throw badRequest("invalid trade");
    return s.priceRange(trade);
  });
