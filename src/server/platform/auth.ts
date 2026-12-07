// Principal is the signed-in user, handed to route handlers by withApi({ auth: true }). "admin" is never
// stored: it comes from the ADMINS setting on every request (see IdentityService.authenticate).
export type Principal = { userId: number; role: "worker" | "customer" | "admin" };

// bearerToken reads "Authorization: Bearer <token>". Browsers cannot set headers on a WebSocket
// handshake, so ?token= is accepted as a fallback.
export function bearerToken(req: Request): string {
  const h = req.headers.get("authorization") ?? "";
  if (h.length > 7 && h.slice(0, 7).toLowerCase() === "bearer ") return h.slice(7).trim();
  return new URL(req.url).searchParams.get("token") ?? "";
}
