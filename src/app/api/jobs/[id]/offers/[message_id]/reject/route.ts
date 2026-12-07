import { jobs, withApi } from "@/server/app";
import { rejectHandler } from "@/server/jobs/http";

export const POST = withApi<{ id?: string; message_id?: string }>((req, ctx) => rejectHandler(jobs())(req, ctx), { auth: true });
