import { jobs, limits, withApi } from "@/server/app";
import { postMessageHandler } from "@/server/jobs/http";

export const POST = withApi<{ id?: string }>((req, ctx) => postMessageHandler(jobs())(req, ctx), { auth: true, limits: [limits.chat] });
