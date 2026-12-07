import { verification, withApi } from "@/server/app";
import { photoHandler } from "@/server/verification/http";

// The card photo, for admins only; it is never under /media.
export const GET = withApi<{ id?: string }>((req, ctx) => photoHandler(verification())(req, ctx), { auth: true, admin: true });
