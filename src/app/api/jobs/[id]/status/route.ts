import { jobs, withApi } from "@/server/app";
import { statusHandler } from "@/server/jobs/http";

export const POST = withApi<{ id?: string }>((req, ctx) => statusHandler(jobs())(req, ctx), { auth: true });
