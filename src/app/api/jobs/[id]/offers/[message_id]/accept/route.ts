import { jobs, withApi } from "@/server/app";
import { acceptHandler } from "@/server/jobs/http";

export const POST = withApi<{ id?: string; message_id?: string }>((req, ctx) => acceptHandler(jobs())(req, ctx), { auth: true });
