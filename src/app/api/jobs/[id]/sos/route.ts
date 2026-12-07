import { limits, safety, withApi } from "@/server/app";
import { raiseHandler } from "@/server/safety/http";

export const POST = withApi<{ id?: string }>((req, ctx) => raiseHandler(safety())(req, ctx), { auth: true, limits: [limits.sos] });
