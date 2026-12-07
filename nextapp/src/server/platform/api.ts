import type { Redis } from "ioredis";
import { bearerToken, type Principal } from "./auth";
import { ApiError, errorResponse } from "./errors";
import { allow, type Limiter } from "./ratelimit";

export type Ctx<P> = { principal: Principal | null; params: P };
export type Handler<P> = (req: Request, ctx: Ctx<P>) => Promise<Response> | Response;
type RouteContext = { params: Promise<Record<string, string | string[]>> };

export type ApiOptions = {
  // auth requires a signed-in user with a session (401 unauthorized / no_session otherwise).
  auth?: boolean;
  // limits run after authentication, in order; they can key on the principal.
  limits?: Limiter[];
};

export type ApiDeps = {
  redis: () => Redis;
  authenticate: (token: string) => Promise<Principal>;
  // perIP applies to every request before anything else; userLimits after auth on auth routes.
  perIP: Limiter;
  userLimits: Limiter[];
};

const rateLimited = new ApiError(429, "rate_limited", "too many requests, try again shortly");

// createApi returns withApi, the wrapper every route handler goes through. It applies, in the
// same order as the Go middleware chain: the per-IP limit, authentication, the per-user limits,
// then the handler, and maps any thrown error to the {error, message} body.
export function createApi(deps: ApiDeps) {
  async function check(req: Request, l: Limiter, p: Principal | null): Promise<Response | null> {
    const key = l.key(req, p);
    if (!key) return null;
    const { ok, retryAfterMs } = await allow(deps.redis(), l.name, key, l.limit);
    if (ok) return null;
    const res = errorResponse(req, rateLimited);
    res.headers.set("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
    return res;
  }

  return function withApi<P = Record<string, string>>(handler: Handler<P>, opts: ApiOptions = {}) {
    return async (req: Request, rc?: RouteContext): Promise<Response> => {
      try {
        let res = await check(req, deps.perIP, null);
        if (res) return res;
        let principal: Principal | null = null;
        if (opts.auth) principal = await deps.authenticate(bearerToken(req));
        for (const l of [...(opts.auth ? deps.userLimits : []), ...(opts.limits ?? [])]) {
          if ((res = await check(req, l, principal))) return res;
        }
        const params = ((await rc?.params) ?? {}) as P;
        return await handler(req, { principal, params });
      } catch (err) {
        return errorResponse(req, err);
      }
    };
  };
}

// mustPrincipal returns the signed-in user; it throws if the route was not wrapped with auth
// (a programmer error, answered as 500).
export function mustPrincipal(ctx: Ctx<unknown>): Principal {
  if (!ctx.principal) throw new Error("route is missing auth: true");
  return ctx.principal;
}
