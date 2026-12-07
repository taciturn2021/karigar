import { rm } from "node:fs/promises";
import { mustPrincipal, type Ctx, type Handler } from "../platform/api";
import { badRequest, json, pathId } from "../platform/errors";
import { parseMultipart } from "../platform/media";
import type { ReviewsService } from "./service";

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};

// POST /api/jobs/{id}/review (multipart: rating, optional body, optional audio). Wrapped with auth.
export function createReviewHandler(s: ReviewsService): Handler<{ id?: string }> {
  return async (req, ctx) => {
    const p = mustPrincipal(ctx as Ctx<unknown>);
    const jobId = pathId(ctx.params.id, "id");
    const form = await parseMultipart(req);
    // Like Go's strconv.Atoi: optional sign, digits only.
    const r = field(form, "rating").trim();
    const rating = /^[+-]?\d+$/.test(r) ? Number(r) : NaN;
    if (!Number.isSafeInteger(rating)) throw badRequest("rating is required (1 to 5)");
    const body = field(form, "body");
    const url = await s.media.save(form, "audio", "audio");
    try {
      return json(201, await s.create(jobId, p.userId, { rating, body: body === "" ? null : body, audio_url: url === "" ? null : url }));
    } catch (err) {
      // do not leave an orphaned upload behind
      if (url !== "") await rm(s.media.path(url), { force: true }).catch(() => {});
      throw err;
    }
  };
}
