import { withApi, workers } from "@/server/app";
import { detailHandler } from "@/server/workers/http";

export const GET = withApi<{ id?: string }>((req, ctx) => detailHandler(workers())(req, ctx), { auth: true });
