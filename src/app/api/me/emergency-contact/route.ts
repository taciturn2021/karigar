import { identity, withApi } from "@/server/app";
import { deleteContactHandler, getContactHandler, putContactHandler } from "@/server/identity/http";

// The caller's own emergency contact; nobody else's can be read here.
export const GET = withApi((req, ctx) => getContactHandler(identity())(req, ctx), { auth: true });
export const PUT = withApi((req, ctx) => putContactHandler(identity())(req, ctx), { auth: true });
export const DELETE = withApi((req, ctx) => deleteContactHandler(identity())(req, ctx), { auth: true });
