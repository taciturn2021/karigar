import { rm } from "node:fs/promises";
import { mustPrincipal, type Ctx, type Handler } from "../platform/api";
import { badRequest, json, pathId } from "../platform/errors";
import { parseMultipart } from "../platform/media";
import { ratingParts, type ReviewsService } from "./service";

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};

// POST /api/jobs/{id}/review (multipart: quality, punctuality, price, optional body, optional audio). Wrapped with auth.
export function createReviewHandler(s: ReviewsService): Handler<{ id?: string }> {
  return async (req, ctx) => {
    const p = mustPrincipal(ctx as Ctx<unknown>);
    const jobId = pathId(ctx.params.id, "id");
    const form = await parseMultipart(req);
    // Each rating is an integer: optional sign, digits only. The service checks the range.
    const stars = (name: (typeof ratingParts)[number]) => {
      const r = field(form, name).trim();
      const n = /^[+-]?\d+$/.test(r) ? Number(r) : NaN;
      if (!Number.isSafeInteger(n)) throw badRequest(`${name} is required (1 to 5)`);
      return n;
    };
    const [quality, punctuality, price] = ratingParts.map(stars);
    const body = field(form, "body");
    const url = await s.media.save(form, "audio", "audio");
    try {
      return json(201, await s.create(jobId, p.userId, { quality, punctuality, price, body: body === "" ? null : body, audio_url: url === "" ? null : url }));
    } catch (err) {
      // do not leave an orphaned upload behind
      if (url !== "") await rm(s.media.path(url), { force: true }).catch(() => {});
      throw err;
    }
  };
}
