import { mustPrincipal, type Handler } from "../platform/api";
import { errForbidden, json } from "../platform/errors";
import type { ProblemsService } from "./service";

// POST /api/problems (customers only). Wrapped with auth and the ai limit.
export function describeHandler(s: ProblemsService): Handler<unknown> {
  return async (req, ctx) => {
    if (mustPrincipal(ctx).role !== "customer") throw errForbidden;
    return json(200, await s.describe(req));
  };
}
