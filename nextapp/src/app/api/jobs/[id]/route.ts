import { jobs, withApi } from "@/server/app";
import { getHandler } from "@/server/jobs/http";

export const GET = withApi<{ id?: string }>((req, ctx) => getHandler(jobs())(req, ctx), { auth: true });
