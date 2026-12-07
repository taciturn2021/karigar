import { withApi, workers } from "@/server/app";
import { setOnlineHandler } from "@/server/workers/http";

export const PUT = withApi((req, ctx) => setOnlineHandler(workers())(req, ctx), { auth: true });
