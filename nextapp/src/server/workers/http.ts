import { mustPrincipal, type Ctx, type Handler } from "../platform/api";
import { badRequest, decodeJSON, errForbidden, json, pathId } from "../platform/errors";
import type { LatLng, ProfileInput, WorkersService } from "./service";

// worker wraps a handler so only workers get in (403 forbidden otherwise) and answers 200 with its result.
function worker<P>(h: (req: Request, userId: number) => Promise<unknown>): Handler<P> {
  return async (req, ctx) => {
    const p = mustPrincipal(ctx as Ctx<unknown>);
    if (p.role !== "worker") throw errForbidden;
    return json(200, await h(req, p.userId));
  };
}

// The Go backend decodes JSON bodies into structs: null or a missing key leaves the zero value,
// a value of the wrong JSON type is "invalid JSON body", unknown keys are ignored.
const invalid = () => badRequest("invalid JSON body");

function object(v: unknown): Record<string, unknown> {
  if (v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw invalid();
  return v as Record<string, unknown>;
}

function opt<T extends "string" | "number" | "boolean">(v: unknown, type: T) {
  if (v === undefined || v === null) return null;
  if (typeof v !== type) throw invalid();
  return v as T extends "string" ? string : T extends "number" ? number : boolean;
}

function int(v: unknown): number | null {
  const n = opt(v, "number");
  if (n !== null && !Number.isInteger(n)) throw invalid();
  return n;
}

function strings(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw invalid();
  return v.map((s) => opt(s, "string") ?? "");
}

export function profileInput(body: unknown): ProfileInput {
  const b = object(body);
  return {
    name: opt(b.name, "string") ?? "",
    trade: opt(b.trade, "string") ?? "",
    skills: strings(b.skills),
    years_exp: int(b.years_exp),
    area: opt(b.area, "string"),
    lat: opt(b.lat, "number") ?? 0,
    lng: opt(b.lng, "number") ?? 0,
    intro_audio_url: opt(b.intro_audio_url, "string"),
  };
}

// parseFloat mirrors Go's strconv.ParseFloat for decimal input: no surrounding spaces, "inf",
// "infinity" and "nan" in any case, and an out-of-range value is an error.
function parseFloat(s: string): number | null {
  if (/^[+-]?(inf|infinity)$/i.test(s)) return s.startsWith("-") ? -Infinity : Infinity;
  if (/^[+-]?nan$/i.test(s)) return NaN;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// parseLatLng reads lat and lng: both or neither, valid ranges.
function parseLatLng(q: URLSearchParams): LatLng | null {
  const la = q.get("lat") ?? "";
  const ln = q.get("lng") ?? "";
  if (la === "" && ln === "") return null;
  if (la === "" || ln === "") throw badRequest("lat and lng must be given together");
  const lat = parseFloat(la);
  const lng = parseFloat(ln);
  if (lat === null || lng === null || Number.isNaN(lat) || Number.isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw badRequest("invalid lat or lng");
  }
  return { lat, lng };
}

// POST /api/workers/onboard (multipart audio, field). Wrapped with auth and the ai limit.
export const onboardHandler = (s: WorkersService): Handler<unknown> => worker((req, uid) => s.onboard(uid, req));

// PUT /api/workers/me
export const saveProfileHandler = (s: WorkersService): Handler<unknown> =>
  worker(async (req, uid) => s.saveProfile(uid, profileInput(await decodeJSON(req))));

// PUT /api/workers/me/online {is_online}
export const setOnlineHandler = (s: WorkersService): Handler<unknown> =>
  worker(async (req, uid) => {
    const online = opt(object(await decodeJSON(req)).is_online, "boolean");
    if (online === null) throw badRequest("is_online is required");
    return s.setOnline(uid, online);
  });

// GET /api/workers?trade=&lat=&lng=&radius_km= (any signed-in user)
export function searchHandler(s: WorkersService): Handler<unknown> {
  return async (req) => {
    const q = new URL(req.url).searchParams;
    const from = parseLatLng(q);
    let radius = 5;
    const v = q.get("radius_km") ?? "";
    if (v !== "") {
      const r = parseFloat(v);
      if (r === null || Number.isNaN(r) || r <= 0) throw badRequest("invalid radius_km");
      radius = Math.min(r, 50);
    }
    return json(200, await s.search(q.get("trade") ?? "", from, radius));
  };
}

// GET /api/workers/{id}?lat=&lng= (any signed-in user)
export function detailHandler(s: WorkersService): Handler<{ id?: string }> {
  return async (req, { params }) => {
    const id = pathId(params.id, "id");
    return json(200, await s.detail(id, parseLatLng(new URL(req.url).searchParams)));
  };
}
