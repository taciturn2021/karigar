import { verification, withApi } from "@/server/app";
import { pendingHandler } from "@/server/verification/http";

export const GET = withApi((req, ctx) => pendingHandler(verification())(req, ctx), { auth: true, admin: true });
