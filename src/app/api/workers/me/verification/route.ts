import { limits, verification, withApi } from "@/server/app";
import { ownHandler, submitHandler } from "@/server/verification/http";

export const GET = withApi((req, ctx) => ownHandler(verification())(req, ctx), { auth: true });
export const POST = withApi((req, ctx) => submitHandler(verification())(req, ctx), { auth: true, limits: [limits.idCheck] });
