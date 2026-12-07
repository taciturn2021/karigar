import { jobs, limits, withApi } from "@/server/app";
import { createHandler, listHandler } from "@/server/jobs/http";

export const POST = withApi((req, ctx) => createHandler(jobs())(req, ctx), { auth: true, limits: [limits.newJobs] });
export const GET = withApi((req, ctx) => listHandler(jobs())(req, ctx), { auth: true });
