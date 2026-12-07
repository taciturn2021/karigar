import { safety, withApi } from "@/server/app";
import { listHandler } from "@/server/safety/http";

export const GET = withApi((req, ctx) => listHandler(safety())(req, ctx), { auth: true, admin: true });
