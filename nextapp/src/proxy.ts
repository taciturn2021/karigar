import { NextResponse, type NextRequest } from "next/server";
import { PATH_HEADER } from "./lib/cookies";
import { config as appConfig } from "./server/platform/config";

// CORS, ported from the Go platform.CORS: the origins in CORS_ORIGINS exactly, plus any
// http://localhost:<port> and http://127.0.0.1:<port> (local dev). Production is same-origin.
function allowed(origin: string, list: string[]): boolean {
  if (!origin) return false;
  if (list.includes(origin)) return true;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  // Go's url.Parse keeps an empty path for "http://host:port"; WHATWG URL reports "/".
  const bare = origin === `${u.protocol}//${u.host}`;
  return u.protocol === "http:" && u.port !== "" && bare && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
}

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (!/^\/(api|media)(\/|$)/.test(path)) {
    // Pages: tell the root layout the address, so <html lang dir> can follow the worker pages' Urdu default.
    const headers = new Headers(req.headers);
    headers.set(PATH_HEADER, path);
    return NextResponse.next({ request: { headers } });
  }
  const origin = req.headers.get("origin") ?? "";
  if (!allowed(origin, appConfig().corsOrigins)) return NextResponse.next();
  const headers = {
    "Access-Control-Allow-Origin": origin,
    Vary: "Origin",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Max-Age": "600",
  };
  if (req.method === "OPTIONS") return new NextResponse(null, { status: 204, headers });
  return NextResponse.next({ headers });
}

export const config = { matcher: ["/api/:path*", "/media/:path*", "/((?!_next/|api/|media/).*)"] };
