import type { Redis } from "ioredis";
import { bearerToken, type Principal } from "./auth";
import { ApiError, errForbidden, errorResponse } from "./errors";
import { allow, type Limiter } from "./ratelimit";

export type Ctx<P> = { principal: Principal | null; params: P };
export type Handler<P> = (req: Request, ctx: Ctx<P>) => Promise<Response> | Response;
type RouteContext = { params: Promise<Record<string, string | string[]>> };

export type ApiOptions = {
  // auth requires a signed-in user with a session (401 unauthorized / no_session otherwise).
  auth?: boolean;
  // admin lets only admins in (403 forbidden for everyone else). Every other auth route refuses admins,
  // so they cannot post problems, book or chat, unless anyRole is set (GET /api/me).
  admin?: boolean;
  anyRole?: boolean;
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

// createApi returns withApi, the wrapper every route handler goes through. It applies, in this
// order: the per-IP limit, authentication and the admin rule, the per-user limits,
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
        // admin implies auth, so an admin route can never be left open by a missing flag.
        const auth = opts.auth || opts.admin;
        if (auth) {
          principal = await deps.authenticate(bearerToken(req));
          if (!opts.anyRole && (principal.role === "admin") !== !!opts.admin) throw errForbidden;
        }
        for (const l of [...(auth ? deps.userLimits : []), ...(opts.limits ?? [])]) {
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
