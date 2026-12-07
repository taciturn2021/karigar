// The API error model, matching the Go platform.Error / WriteError / WriteJSON / DecodeJSON.

// ApiError is a domain error that maps to an HTTP response: {"error": code, "message": message}.
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const errUnauthorized = new ApiError(401, "unauthorized", "login required");
export const errForbidden = new ApiError(403, "forbidden", "not allowed");
export const errNotFound = new ApiError(404, "not_found", "not found");

export const badRequest = (msg: string) => new ApiError(400, "bad_request", msg);
export const conflict = (code: string, msg: string) => new ApiError(409, code, msg);

// json writes v with the given status. Like Go's json.Encoder it ends the body with a newline.
// Status 204 has no body.
export function json(status: number, v: unknown, headers?: HeadersInit): Response {
  if (status === 204) return new Response(null, { status, headers });
  const h = new Headers(headers);
  h.set("Content-Type", "application/json");
  return new Response(JSON.stringify(v) + "\n", { status, headers: h });
}

// errorResponse maps err to an API error; unknown errors are logged and returned as a
// generic 500 that never includes the underlying details.
// Like Go's errors.As, an ApiError found in the `cause` chain counts too.
export function errorResponse(req: Request, err: unknown): Response {
  for (let e = err; e instanceof Error; e = e.cause) {
    if (e instanceof ApiError) return json(e.status, { error: e.code, message: e.message });
  }
  console.error(`${req.method} ${new URL(req.url).pathname}:`, err);
  return json(500, { error: "internal", message: "internal error" });
}

class TooLarge extends Error {}

// readBody reads the request body, refusing more than max bytes (like http.MaxBytesReader).
export async function readBody(req: Request, max: number): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(req.headers.get("content-length")) > max) throw new TooLarge();
  if (!req.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    size += r.value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new TooLarge();
    }
    chunks.push(r.value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

// decodeJSON parses a JSON request body of at most 1 MiB. An empty, oversized or malformed
// body is 400 bad_request "invalid JSON body".
export async function decodeJSON(req: Request): Promise<unknown> {
  try {
    return JSON.parse(new TextDecoder().decode(await readBody(req, 1 << 20)));
  } catch {
    throw badRequest("invalid JSON body");
  }
}

// The Go backend decodes JSON bodies into structs: null or a missing key leaves the zero value,
// a value of the wrong JSON type is "invalid JSON body", unknown keys are ignored. These helpers
// read a decoded body the same way.
const invalidJSON = () => badRequest("invalid JSON body");

// jsonObject is the decoded body as an object (null counts as empty).
export function jsonObject(v: unknown): Record<string, unknown> {
  if (v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw invalidJSON();
  return v as Record<string, unknown>;
}

// jsonOpt returns v when it has the given JSON type, null when missing or null.
export function jsonOpt<T extends "string" | "number" | "boolean">(v: unknown, type: T) {
  if (v === undefined || v === null) return null;
  if (typeof v !== type) throw invalidJSON();
  return v as T extends "string" ? string : T extends "number" ? number : boolean;
}

// jsonInt is jsonOpt for a whole number.
export function jsonInt(v: unknown): number | null {
  const n = jsonOpt(v, "number");
  if (n !== null && !Number.isInteger(n)) throw invalidJSON();
  return n;
}

// pathId parses a positive integer path parameter.
export function pathId(value: string | undefined, name: string): number {
  const id = /^\+?\d+$/.test(value ?? "") ? Number(value) : 0;
  if (!Number.isSafeInteger(id) || id <= 0) throw badRequest("invalid " + name);
  return id;
}
